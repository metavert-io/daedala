// rime: ice feathers grown into the wind on meshes (rock edges, ropes, anchors, a cross on a summit): each point's rime
// thickness from how squarely it faces the wind, the wind's speed there, the cloud's liquid water and the time (Makkonen
// 2000: dM/dt = E w V A, collection efficiency E rising with speed and with how thin the thing is), with sheltered points
// (the wind blocked upwind) getting none. Writes the point attribute rime (m) and rimeDir (the way the feathers grow: into
// the wind); pages draw it with daedala/nodes/snow's rimeShading.
import { pointNormals } from './modify.js';
import { meshTree, fieldTriangles, triGeo } from './occlusion.js';
import { rayBVH } from '../geo/bvh.js';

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
    const g = target.clone(), n = g.pointCount, P = g.P;
    let N; if (g.points.has('N')) N = g.points.data('N'); else { N = pointNormals(g); g.points.set('N', 'f32', 3, N); }
    const a = s.toward * Math.PI / 180, wx = Math.cos(a), wz = Math.sin(a);
    // collection efficiency: Stokes number of 15 um droplets against the object's size (Finstad's fit, roughly)
    const K = (1000 * (15e-6) ** 2 * s.windSpeed) / (9 * 1.7e-5 * s.size), E = Math.max(0, Math.min(1, K / (K + 0.5)) - 0.05);
    const occ = [];
    const addGeo = geo => { if (geo.primCount) { const q = meshTree(geo); if (q.triangles) occ.push(q); } for (const [, f] of geo.fields) if (f.kind === 'height' && f.layers.has('height')) { const { P: FP, tris } = fieldTriangles(f, 1, [-1e9, -1e9, -1e9, 1e9, 1e9, 1e9]); if (tris.length) occ.push(meshTree(triGeo(FP, tris))); } };
    addGeo(g); rest.forEach(addGeo);
    const hit = { t: 0, k: -1, u: 0, v: 0 }, rimeA = g.points.add('rime', 'f32', 1).data, dir = g.points.add('rimeDir', 'f32', 3).data;
    const rate = E * s.lwc * 1e-3 * s.windSpeed;   // kg/m^2/s on a surface square to the wind
    let maxT = 0, rimed = 0;
    for (let i = 0; i < n; i++) {
      const nx = N[i * 3], ny = N[i * 3 + 1], nz = N[i * 3 + 2], facing = -(nx * wx + nz * wz);
      dir[i * 3] = -wx; dir[i * 3 + 1] = 0; dir[i * 3 + 2] = -wz;
      if (facing <= -0.2) continue;   // (the lee side: a little on edges round it, none behind)
      const ox = P[i * 3] + nx * 0.02, oy = P[i * 3 + 1] + ny * 0.02, oz = P[i * 3 + 2] + nz * 0.02;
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
