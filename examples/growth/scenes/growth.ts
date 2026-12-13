// Something that grows: veins routed over the host (host.ts) by shortest paths, then beads (spores) along them and small
// blossoms at their ends. A few roots low on the form and a few thousand tips scattered by a density field; first a sparse
// set of arteries finds its way to the roots and the ground along them becomes cheap, then every tip is routed and the
// network merges like a river system. Flow (tips fed) sets each vein's width, the length along the route from the root when
// it is born, and the host's surface is reached from the nearest vein a little later the further it lies (arrival). The
// host's sky visibility (occlusion) shades the page.
//   daedala test scenes/growth.ts
//   daedala render scenes/growth.ts veins --view persp --color birth
//   daedala params set tips=5000 roots=4 seed=11     (then daedala bake)
import { graph } from 'daedala';
import { buildHost } from './host.ts';
import { buildPlinth } from './set.ts';

// cost and density over the host, the roots and the tips (the params: how many tips, how many roots, the seed)
export function buildSeeds(g: any) {
  return g.once('seeds', () => {
    const tips = g.param('tips', { type: 'int', default: 3200, min: 200, max: 12000, doc: 'vein tips scattered over the form (each grows a route to a root)' });
    const roots = g.param('roots', { type: 'int', default: 3, min: 1, max: 8, doc: 'where the veins start, spread round the foot' });
    const seed = g.param('seed', { type: 'int', default: 7, min: 0, max: 9999, doc: 'a different growth: the noise the veins follow, where the tips land, which become arteries' });
    const host = buildHost(g);
    // cost: veins prefer the valleys of a broad noise, with fine noise to make them wander; tip density: quiet and busy regions
    const fields = g.wrangle('growth_fields', host, {
      reads: ['P'], writes: { cost: 'f32', density: 'f32' }, seed,
      params: { broadFreq: 2.6, fineFreq: 38, broadAmp: 14, fineAmp: 6, ridgeAmp: 3, offset: [3.1, 7.7, 1.9], densityFreq: 1.7, densityMin: 0.06 },
      code: ({ n, P, cost, density, noise, smooth, params: p }) => {
        for (let i = 0; i < n; i++) {
          const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2], o = p.offset;
          const broad = noise(x * p.broadFreq + o[0], y * p.broadFreq + o[1], z * p.broadFreq + o[2]);
          const fine = noise(x * p.fineFreq - o[0], y * p.fineFreq - o[1], z * p.fineFreq - o[2]);
          const ridge = Math.abs(noise(x * p.broadFreq * 2.3 + 17, y * p.broadFreq * 2.3 + 17, z * p.broadFreq * 2.3 + 17) - 0.5) * 2;
          cost[i] = 0.2 + p.broadAmp * broad * broad + p.fineAmp * fine + p.ridgeAmp * ridge;
          density[i] = p.densityMin + (1 - p.densityMin) * smooth(0.32, 0.62, noise(x * p.densityFreq + 41.3, y * p.densityFreq + 41.3, z * p.densityFreq + 41.3));
        }
      },
    });
    // roots: the points nearest targets low on the form, round it; tips: scattered by density, snapped onto the mesh
    const spots = g.scatter('tip_spots', fields, { count: tips, seed, densityAttrib: 'density' });
    const marked = g.wrangle('roots_and_tips', [fields, spots], {
      reads: ['P'], writes: { root: 'f32', tip: 'f32', arteryTip: 'f32' }, seed, params: { roots, angle: 200, height: 0.05, band: 0.012, arteryFraction: 0.07 },
      code: ({ n, P, root, tip, arteryTip, input, randf, params: p }) => {
        const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], P[i * 3 + c]); hi[c] = Math.max(hi[c], P[i * 3 + c]); }
        const c = lo.map((v, k) => (v + hi[k]) / 2);
        const nearest = (x, y, z, band = Infinity) => { let b = -1, bd = Infinity; for (let i = 0; i < n; i++) { if (Math.abs(P[i * 3 + 1] - y) > band) continue; const d = (P[i * 3] - x) ** 2 + (P[i * 3 + 1] - y) ** 2 + (P[i * 3 + 2] - z) ** 2; if (d < bd) { bd = d; b = i; } } return b; };
        // a root is the point furthest out toward its side among those at its height just above the foot, so the veins rise
        // from where the figure meets the plinth
        for (let r = 0; r < p.roots; r++) {
          const a = (p.angle + 360 * r / p.roots) * Math.PI / 180, x = c[0] + Math.cos(a) * 3, y = lo[1] + p.height * (1 + 0.6 * (r % 2)), z = c[2] + Math.sin(a) * 3;
          const k = nearest(x, y, z, p.band); root[k >= 0 ? k : nearest(x, y, z)] = 1;
        }
        // each tip onto the nearest corner of the triangle it landed on
        const s = input(1);
        for (let k = 0; k < s.n; k++) { const i = nearest(s.P[k * 3], s.P[k * 3 + 1], s.P[k * 3 + 2]); if (!root[i]) { tip[i] = 1; if (randf(k + 0.5) < p.arteryFraction) arteryTip[i] = 1; } }
      },
    });
    return { host, marked, tips, roots, seed };
  });
}

// the vein tree: arteries first, then every tip; relaxed, laid back onto the surface, born along the route, as wide as it feeds
export function buildVeins(g: any) {
  return g.once('veins', () => {
    const { host, marked } = buildSeeds(g);
    // pass 1, arteries: their ground becomes cheap (and a soft halo round them), so every later route is drawn onto them
    const arteries = g.shortestpath('artery_paths', marked, { from: 'root > 0.5', to: 'arteryTip > 0.5', cost: 'cost' });
    const cheap = g.wrangle('artery_cost', [marked, arteries], {
      reads: ['P', 'cost'], writes: { cost: 'f32', artery: 'f32' }, params: { discount: 0.3, reach: 0.025 },
      code: ({ n, P, cost, artery, input, smooth, lerp, params: p }) => {
        const a = input(1), src = a.attr('source'); for (let k = 0; k < a.n; k++) artery[src[k]] = 1;
        const cell = p.reach, grid = new Map(), key = (x, y, z) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
        for (let i = 0; i < n; i++) if (artery[i]) { const k = key(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); (grid.get(k) ?? grid.set(k, []).get(k)).push(i); }
        for (let i = 0; i < n; i++) {
          if (artery[i]) { cost[i] *= p.discount; continue; }
          const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2]; let d = Infinity;
          for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) for (let w = -1; w <= 1; w++) for (const j of grid.get(`${Math.floor(x / cell) + u},${Math.floor(y / cell) + v},${Math.floor(z / cell) + w}`) ?? []) d = Math.min(d, Math.hypot(P[j * 3] - x, P[j * 3 + 1] - y, P[j * 3 + 2] - z));
          if (d < p.reach) cost[i] *= lerp(1, p.discount, smooth(0, 0.35, 0.35 * (1 - d / p.reach)));
        }
      },
    });
    // pass 2: every tip; then relaxed along the veins (the tree's points move toward their neighbours on it)
    const tree = g.shortestpath('veins_raw', cheap, { from: 'root > 0.5', to: 'tip > 0.5', cost: 'cost' });
    const relaxed = g.smooth('veins_relaxed', tree, { iterations: 14, strength: 0.5, keepVolume: false });
    // back onto the host: along its normal at the nearest place, so the veins lie on the surface and know which way is out
    const laid = g.wrangle('veins_laid', [relaxed, host], {
      reads: ['P'], writes: { P: 'f32x3', N: 'f32x3' },
      code: ({ n, P, N, input, detail }) => {
        const h = input(1); let worst = 0, missed = 0;
        for (let i = 0; i < n; i++) {
          const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2], q = h.nearest(x, y, z);
          let nx = q.at('N', 0), ny = q.at('N', 1), nz = q.at('N', 2); const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
          const r = h.intersect(x + nx * 0.03, y + ny * 0.03, z + nz * 0.03, -nx * 0.06, -ny * 0.06, -nz * 0.06);
          const px = r ? r.x : q.x, py = r ? r.y : q.y, pz = r ? r.z : q.z;
          if (!r) missed++;
          worst = Math.max(worst, Math.hypot(px - x, py - y, pz - z));
          P[i * 3] = px; P[i * 3 + 1] = py; P[i * 3 + 2] = pz; N[i * 3] = nx; N[i * 3 + 1] = ny; N[i * 3 + 2] = nz;
        }
        detail.laid = { moved: worst, missed };
      },
    });
    // birth: the length along the route from the root; width: flow^0.4 (Murray-like), softened along the veins
    return g.wrangle('veins', laid, {
      reads: ['P', 'parent', 'flow', 'end', 'tip'], writes: { birth: 'f32', width: 'f32' }, params: { exponent: 0.4, soften: 3 },
      code: ({ n, P, parent, flow, end, tip, birth, width, detail, params: p }) => {
        // points come parents first (by cost from the roots), so one pass in order measures every route
        let ordered = 1, rootFlow = 0, ends = 0;
        for (let i = 0; i < n; i++) {
          const q = parent[i];
          if (q < 0) { birth[i] = 0; rootFlow += flow[i]; continue; }
          if (q > i) ordered = 0;
          birth[i] = birth[q] + Math.hypot(P[i * 3] - P[q * 3], P[i * 3 + 1] - P[q * 3 + 1], P[i * 3 + 2] - P[q * 3 + 2]);
        }
        for (let i = 0; i < n; i++) { width[i] = flow[i] ** p.exponent; ends += end[i]; }
        for (let it = 0; it < p.soften; it++) {   // each step moves halfway toward the mean of its parent and children
          const sum = new Float64Array(n), cnt = new Float64Array(n);
          for (let i = 0; i < n; i++) { const q = parent[i]; if (q >= 0) { sum[i] += width[q]; cnt[i]++; sum[q] += width[i]; cnt[q]++; } }
          for (let i = 0; i < n; i++) if (cnt[i]) width[i] = 0.5 * width[i] + 0.5 * sum[i] / cnt[i];
        }
        let born = 1, tips = 0; for (let i = 0; i < n; i++) { if (parent[i] >= 0 && birth[parent[i]] > birth[i]) born = 0; tips += tip[i]; }
        // every tip's flow arrives at a root: what the roots carry is the number of ends
        detail.veins = { ordered, bornAfterParent: born, rootFlow, ends, tips, birthMax: Math.max(...birth), widthMax: Math.max(...width) };
      },
    });
  });
}

// blossoms at the vein ends, spores along the veins, and when the growth reaches each point of the host
export function buildBloom(g: any) {
  return g.once('bloom', () => {
    const { host } = buildSeeds(g), veins = buildVeins(g);
    // one blossom candidate per vein end (not the roots); the page opens a share of them, by rnd
    const ends = g.blast('vein_ends', veins, { keep: true, select: 'tip > 0.5 && parent >= 0' });
    const blossoms = g.wrangle('blossoms', ends, {
      reads: ['birth'], writes: { birth: 'f32', rnd: 'f32', size: 'f32' }, params: { delay: 0.25 },
      code: ({ n, birth, rnd: r, size, randf, params: p }) => {
        for (let i = 0; i < n; i++) { r[i] = randf(i * 3 + 11); size[i] = 0.45 + 0.55 * randf(i * 7 + 5) ** 2.2; birth[i] += p.delay * (0.4 + randf(i + 99)); }
      },
    });
    // spores: points scattered over the host, kept where they lie close to a vein (closer to the wider ones), born after the
    // vein passes, the further away the later
    const spread = g.scatter('spore_spots', host, { count: 26000, seed: 23 });
    const spores = g.wrangle('spores', [spread, veins], {
      reads: ['P'], writes: { birth: 'f32', rnd: 'f32', size: 'f32', keep: 'f32' }, params: { reach: 0.075, spread: 4 },
      code: ({ n, P, birth, rnd: r, size, keep, input, randf, params: p }) => {
        const v = input(1);
        for (let i = 0; i < n; i++) {
          const h = v.nearest(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]), w = h.at('width');
          const reach = p.reach * (0.35 + 0.65 * randf(i + 3)) * (0.6 + Math.min(Math.max((w - 1) / 5, 0), 1));
          keep[i] = h.dist <= reach && h.dist >= 0.0015 * w ? 1 : 0;
          birth[i] = h.at('birth') + h.dist * p.spread + 0.05 * randf(i);
          r[i] = randf(i * 5 + 1);
          size[i] = (0.25 + 0.75 * randf(i * 13 + 2) ** 3) * Math.max(0, 1 - 0.6 * h.dist / reach);
        }
      },
    });
    const kept = g.blast('spores_kept', spores, { keep: true, select: 'keep > 0.5' });
    // the surface: arrival = the nearest vein's birth plus a slower creep across it; how far that vein is
    const arrival = g.wrangle('surface_arrival', [host, veins], {
      reads: ['P'], writes: { arrival: 'f32', veindist: 'f32' }, params: { spread: 4 },
      code: ({ n, P, arrival, veindist, input, detail, params: p }) => {
        const v = input(1), birth = v.attr('birth');
        for (let i = 0; i < n; i++) { const h = v.nearest(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); veindist[i] = h.dist; arrival[i] = h.at('birth') + h.dist * p.spread; }
        detail.arrival = { spread: p.spread, veinBirthMax: Math.max(...birth) };
      },
    });
    // how much of the sky each point of the host sees (its own folds, the hole, the plinth at its foot), for the page's
    // ambient light
    const surface = g.occlusion('surface', [arrival, buildPlinth(g)], { rays: 128, distance: 0.6, soft: false, bias: 0.004, seed: 3 });
    return { blossoms, spores: kept, surface };
  });
}

export default graph('growth', g => {
  const { marked, tips, roots } = buildSeeds(g), veins = buildVeins(g), { blossoms, spores, surface } = buildBloom(g);
  g.assert('roots_and_tips_marked', marked, { expect: [`point.root.mean * points > ${roots - 0.5}`, `point.tip.mean * points > ${0.85 * tips}`], values: ['points'] });
  // every tip reached; routes merge (far fewer branches than tips); the flow is conserved: what the roots carry is every end
  g.assert('rivers_merge', veins, {
    expect: ['detail.shortestpath.unreached == 0', 'detail.shortestpath.curves < 0.9 * detail.shortestpath.ends', 'detail.shortestpath.maxFlow > 100', `detail.shortestpath.starts == ${roots}`,
      'detail.veins.rootFlow == detail.veins.ends', 'detail.veins.ordered == 1', 'detail.veins.bornAfterParent == 1'],
    values: ['detail.shortestpath', 'detail.veins'],
  });
  // the veins lie on the surface: relaxing moved them off it by millimetres, and every one was laid back along the normal
  g.assert('veins_on_surface', veins, { expect: ['detail.laid.moved < 0.01', 'detail.laid.missed < 0.001 * points'], values: ['detail.laid'] });
  g.assert('blossoms_at_ends', blossoms, { expect: ['points > 500', 'point.size.min >= 0.45', 'point.size.max <= 1'], values: ['points'] });
  g.assert('spores_near_veins', spores, { expect: ['points > 5000', 'point.size.min >= 0'], values: ['points'] });
  // the whole surface is reached, a little after its nearest vein; the hole and the folds see less sky
  g.assert('surface_reached', surface, {
    expect: ['point.arrival.min >= 0', 'point.arrival.max <= detail.arrival.veinBirthMax + detail.arrival.spread * point.veindist.max + 0.001', 'point.veindist.max < 0.5', 'point.ao.min >= 0', 'point.ao.max <= 1', 'point.ao.mean > 0.4', 'point.ao.min < 0.5'],
    values: ['point.arrival', 'point.veindist', 'point.ao'],
  });
  g.output(veins, blossoms, spores, surface);
});
