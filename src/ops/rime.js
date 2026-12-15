// rime: ice feathers grown into the wind on meshes (rock edges, ropes, anchors, a cross on a summit): each point's rime
// thickness from how squarely it faces the wind, the wind's speed there, the cloud's liquid water and the time (Makkonen
// 2000: dM/dt = E w V A, collection efficiency E rising with speed and with how thin the thing is), with sheltered points
// (the wind blocked upwind) getting none. Writes the point attribute rime (m) and rimeDir (the way the feathers grow: into
// the wind); pages draw it with daedala/nodes/snow's rimeShading.
import { pointNormals } from './modify.js';
import { meshTree, fieldGrid, fieldTriangles, triGeo } from './occlusion.js';
import { meshTriangles } from './obstacles.js';
import { rayBVH } from '../geo/bvh.js';
import { nodeMemory, plannedFits, plannedWork } from '../geo/limits.js';

// The rays (geo/limits.js WORK_LIMITS.rimeRays): one from every point against every occluder until one blocks it, and four
// for each triangle put in an occluder's ray tree (a height field's made into triangles first). occluders: [{ nt }]
export const rimeRayWork = (points, occluders) => points * occluders.length + 4 * occluders.reduce((t, q) => t + q.nt, 0);
// What a ray tree over nt triangles holds once built (geo/bvh.js buildBVH): its triangles reordered, their order, its nodes'
// bounds and links (at most two nodes a triangle); and what is made and dropped as it is built: the triangles it is built
// from, their centres and boxes, the nodes' arrays before they are cut to size, and the polygons as triangles (or a height
// field's points and corners in plain arrays and its triangles' topology). In values, array by array (as occlusion's).
const treeKept = nt => [[9 * nt, 'triangles'], [nt, 'order'], [12 * nt + 6, 'bounds'], [4 * nt + 2, 'links']];
const treeBuilding = (nt, verts) => [[9 * nt, 'triangles it is built from'], [3 * nt, "triangles' centres"], [6 * nt, "triangles' boxes"], [12 * nt + 12, "nodes' bounds"], [4 * nt + 4, "nodes' links"],
  ...(verts === undefined ? [[4 * nt, 'polygons as triangles']] : [[9 * verts, "height field's points"], [20 * nt, "height field's corners (plain arrays)"], [4.25 * nt + 1, "height field's topology"], [4 * nt, 'its triangles']])];
const sum = list => list.reduce((t, [v]) => t + v, 0);

const rime = {
  name: 'rime', version: 1, category: 'simulate',
  summary: "Rime ice grown into the wind on meshes: per point, thickness from how squarely it faces the wind, the wind's speed, the cloud's liquid water content and the hours (Makkonen's accretion: E w V, the collection efficiency rising with speed and falling with the object's size), none where the wind is blocked upwind. Point attributes rime (m) and rimeDir (into the wind). Pages: daedala/nodes/snow rimeShading.",
  inputs: { min: 1, max: 16, doc: 'A mesh (its points, with normals N or from its polygons), then optional occluders (meshes, height fields).' },
  settings: {
    toward: { type: 'number', default: 0, doc: 'Direction the wind blows toward, degrees (0 = +x, 90 = +z).' },
    windSpeed: { type: 'number', default: 15, min: 0, doc: 'm/s.' },
    lwc: { type: 'number', default: 0.2, min: 0, max: 2, doc: 'Supercooled liquid water in the cloud, g/m^3 (0.05 thin cloud to 0.5 dense fog).' },
    hours: { type: 'number', default: 24, min: 0, max: 2160, doc: 'How long the rime grows, hours (at most 90 days).' },
    size: { type: 'number', default: 0.05, min: 0.001, doc: "The object's size across the wind, m (thin ropes catch droplets better than big rocks)." },
    density: { type: 'number', default: 300, min: 50, max: 900, doc: 'Rime density, kg/m^3 (soft rime 200 to 300, hard rime 600 to 900).' },
    distance: { type: 'number', default: 30, min: 0, doc: 'How far upwind a point may be sheltered, m.' },
  },
  reads: ['P', 'N?'], writes: ['points: rime, rimeDir', 'detail.rime'],
  example: "g.rime('rimed', [rope, rock], { toward: 0, windSpeed: 18, lwc: 0.2, hours: 24, size: 0.01 })",
  pitfalls: ['Rime grows on what faces the wind and on edges round it; a flat face square to the wind rimes evenly, a ridge edge most.'],
  cook(ctx, inputs, s) {
    const [target, ...rest] = inputs;
    // what it makes, before it is made: the mesh with its normals, if it has none, and rime and rimeDir (four numbers a point)
    {
      let held = 0;
      for (const t of [target.points, target.verts, target.prims]) for (const a of t.map.values()) held += a.data.length;
      for (const f of target.fields.values()) { if (!f.layers.size) held += f.count ?? 0; for (const d of f.layers.values()) held += d.length; }
      if (target.frames) { held += target.frames.times?.length ?? 0; for (const a of target.frames.attribs?.values() ?? []) held += a.data.length; }
      held += [['N', 3], ['rime', 1], ['rimeDir', 3]].reduce((t, [k, c]) => t + (target.points.has(k) ? 0 : c * target.pointCount), 0);
      plannedFits(ctx.limits, { points: target.pointCount, prims: target.primCount, vertices: target.vertCount, values: held }, `rime (the mesh's ${held} values with its rime)`);
    }
    const g = target.clone(), n = g.pointCount, P = g.P;
    let N; if (g.points.has('N')) N = g.points.data('N'); else { N = pointNormals(g); g.points.set('N', 'f32', 3, N); }
    const a = s.toward * Math.PI / 180, wx = Math.cos(a), wz = Math.sin(a);
    // collection efficiency: Stokes number of 15 um droplets against the object's size (Finstad's fit, roughly)
    const K = (1000 * (15e-6) ** 2 * s.windSpeed) / (9 * 1.7e-5 * s.size), E = Math.max(0, Math.min(1, K / (K + 0.5)) - 0.05);
    // The height fields are cut to where a ray can reach: every ray starts at a point (2 cm out along its normal) and runs
    // `distance` upwind, level, so it stays within the starts' bounds grown by the distance; and two cells more each way, so
    // every triangle a ray may meet is kept (fieldGrid rounds to cells; a start that is not a number casts no ray)
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { const o = P[i * 3 + c] + N[i * 3 + c] * 0.02; if (o < box[c]) box[c] = o; if (o > box[3 + c]) box[3 + c] = o; }
    const near = f => { const m = s.distance + 2 * f.dx; return [box[0] - m, box[1] - m, box[2] - m, box[3] + m, box[4] + m, box[5] + m]; };
    // the occluders, planned before any is built, as addGeo below builds them: each input's closed polygons (the mesh's own
    // first), and its height fields cut near the points
    const plan = [];
    const planGeo = (geo, label) => {
      if (geo.primCount) { const nt = meshTriangles(geo); if (nt) plan.push({ nt, label }); }
      for (const [k, f] of geo.fields) if (f.kind === 'height' && f.layers.has('height')) { const { cols, rows } = fieldGrid(f, 1, near(f)), nt = 2 * (cols.length - 1) * (rows.length - 1); if (nt) plan.push({ nt, verts: cols.length * rows.length, label: `${label}.${k}` }); }
    };
    planGeo(g, 'the mesh'); rest.forEach((geo, i) => planGeo(geo, `input ${i + 2}`));
    // the rays, before any tree is built: a ray from every point against every occluder, and four for each of their triangles
    const built = plan.reduce((t, q) => t + q.nt, 0);
    plannedWork(ctx.limits, 'rimeRays', rimeRayWork(n, plan), { where: 'rime', product: `ray casts (${n} points x ${plan.length} occluders, and four for each of their ${built} triangles put in a ray tree)`, ask: 'Fewer points, or occluders with fewer triangles (a height field cut nearer the points: a shorter distance)' });
    // and what it holds while it casts them: every tree as it is kept, and the largest one's building once (they are built
    // one at a time)
    if (plan.length) {
      const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'rime');
      for (const q of plan) for (const [v, what] of treeKept(q.nt)) mem.reserve(v, `${q.label}'s ray tree (${q.nt} triangles): its ${what}`);
      const big = plan.reduce((x, q) => (sum(treeBuilding(q.nt, q.verts)) > sum(treeBuilding(x.nt, x.verts)) ? q : x));
      for (const [v, what] of treeBuilding(big.nt, big.verts)) mem.reserve(v, `${big.label}'s ray tree as it is built (${big.nt} triangles): the ${what}`);
    }
    const occ = [];
    const addGeo = geo => { if (geo.primCount) { const q = meshTree(geo); if (q.triangles) occ.push(q); } for (const [, f] of geo.fields) if (f.kind === 'height' && f.layers.has('height')) { const { P: FP, tris } = fieldTriangles(f, 1, near(f)); if (tris.length) occ.push(meshTree(triGeo(FP, tris))); } };
    addGeo(g); rest.forEach(addGeo);
    const hit = { t: 0, k: -1, u: 0, v: 0 }, rimeA = g.points.add('rime', 'f32', 1).data, dir = g.points.add('rimeDir', 'f32', 3).data;
    const rate = E * s.lwc * 1e-3 * s.windSpeed;   // kg/m^2/s on a surface square to the wind
    let maxT = 0, rimed = 0;
    for (let i = 0; i < n; i++) {
      const nx = N[i * 3], ny = N[i * 3 + 1], nz = N[i * 3 + 2], facing = -(nx * wx + nz * wz);
      dir[i * 3] = -wx; dir[i * 3 + 1] = 0; dir[i * 3 + 2] = -wz;
      // (the lee side: a little on edges round it, none behind; and none where the normal is not a number (a mesh scaled
      // flat) or the ray would start from no place: it casts no ray)
      if (!(facing > -0.2)) continue;
      const ox = P[i * 3] + nx * 0.02, oy = P[i * 3 + 1] + ny * 0.02, oz = P[i * 3 + 2] + nz * 0.02;
      if (!(Number.isFinite(ox) && Number.isFinite(oy) && Number.isFinite(oz))) continue;
      let open = true; for (const q of occ) if (rayBVH(q.bvh, ox, oy, oz, -wx * s.distance, 0, -wz * s.distance, 0, 1, null, 0, hit) >= 0) { open = false; break; }
      if (!open) continue;
      const t = rate * s.hours * 3600 * Math.max(0.05, facing) / s.density;
      rimeA[i] = t; if (t > maxT) maxT = t; if (t > 1e-3) rimed++;
    }
    g.detail.rime = { efficiency: E, rate, maxThickness: maxT, rimedShare: rimed / Math.max(1, n) };
    return g;
  },
};
export default [rime];
