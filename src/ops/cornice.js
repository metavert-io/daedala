// cornice: overhanging snow cornices grown at lee crests from the wind's snow, built in a voxel (signed-distance) layer
// because they overhang, which a height field cannot.
//
// How they grow (Montagne et al. 1968; Kobayashi et al. 1988; Vogel et al. 2012): blowing snow skims up the windward slope
// close to the surface, where the wind is fast and little of it sticks; at the crest the flow separates, and grains carried
// past the edge in the slowing air stick to whatever they brush, most of all the tip of what is already there, so the lip
// grows out over the lee, in layers, one storm's at a time. Its own weight makes the unsupported part creep and sag, more
// the further out and the longer it hangs, so the lip curls down. A fracture line opens behind it, often further back than
// the rock's edge (a crack; nothing falls here).
//
// Per section across a crest (every `spacing` m), storm by storm on a fine grid (`cell` m): each storm lays a layer where
// the wind slows near the edge: the top thickens and the lip's upper front grows out, both falling off upwind of the edge,
// the underside (sheltered) not at all; between storms the hanging snow creeps down by an amount growing with the square
// of its reach (more in warm snow), so the lip curls. A storm's size follows the drift's deposition at that place (the
// `deposit` layer of a drift result, if the input has one), scaled so the strongest place reaches `overhang`. The
// sections' signed distances, smoothed, are joined along the crest, scalloped by noise, cut by the crack, and meshed by
// marching tetrahedra in the crest's frame.
//
// Points carry strata (when that snow arrived, 0..1: layers), crack (1 on the crack's walls), grow (0..1: when the
// surface there formed, for a page's time-lapse) and root (where that point grew from: lerp root to P by the growth).
import { Geometry } from '../geo/geometry.js';
import { Field } from '../geo/geometry.js';
import { pickField } from './code.js';
import { marchingTets } from '../geo/remesh.js';
import { heightSampler } from '../solvers/wind.js';
import { rng, fbm3 } from '../rand.js';
import { GEO_LIMITS, nodeMemory, overLimit, plannedFits, workCounter } from '../geo/limits.js';

// A cornice's work in cell steps (one cell looked at, a nanosecond or two), part by part: a cell of a section in a storm,
// beyond the cells it looks up and back at (the edge's scan, the creep's support and the dilations' own); the rock's profile
// sampled once; a section's signed distance, a cell; and a crest's volume, a voxel (its noise and two sections sampled, and
// its marching). (WORK_LIMITS.cornice)
export const CORNICE_WORK = { cell: 10, profile: 16, sdf: 90, voxel: 512 };

// ---- crests: cells that are a local high along the wind with a steep fall on the lee, chained across the wind
export function findCrests(h, nx, nz, dx, ox, oz, toward, { minSlope = 35, minLength = 20, lee = 12, mem = nodeMemory(undefined, 'cornice') } = {}) {
  const at = heightSampler(h, nx, nz, dx, ox, oz), a = toward * Math.PI / 180, ux = Math.cos(a), uz = Math.sin(a);
  const cx = -uz, cz = ux, tanS = Math.tan(minSlope * Math.PI / 180), L = Math.max(lee, 2 * dx);
  const pts = [];
  for (let k = 2; k < nz - 2; k++) for (let i = 2; i < nx - 2; i++) {
    const x = ox + (i + 0.5) * dx, z = oz + (k + 0.5) * dx, h0 = h[k * nx + i];
    if (at(x - ux * dx, z - uz * dx) > h0 || at(x + ux * dx, z + uz * dx) > h0) continue;
    if (h0 - at(x + ux * L, z + uz * L) < tanS * L) continue;
    pts.push([x, h0, z, x * cx + z * cz]);
  }
  // group by connectivity (within 2.5 cells), then order each group across the wind
  const used = mem.alloc(Uint8Array, pts.length, 'the crest points grouped'), groups = [];
  const grid = new Map(), key = (x, z) => `${Math.floor(x / (3 * dx))},${Math.floor(z / (3 * dx))}`;
  pts.forEach((p, q) => { const kk = key(p[0], p[2]); if (!grid.has(kk)) grid.set(kk, []); grid.get(kk).push(q); });
  for (let q = 0; q < pts.length; q++) {
    if (used[q]) continue;
    const g = [], stack = [q]; used[q] = 1;
    while (stack.length) {
      const c = stack.pop(); g.push(pts[c]);
      const gx = Math.floor(pts[c][0] / (3 * dx)), gz = Math.floor(pts[c][2] / (3 * dx));
      for (let a2 = -1; a2 <= 1; a2++) for (let b2 = -1; b2 <= 1; b2++) for (const r of grid.get(`${gx + a2},${gz + b2}`) ?? []) {
        if (used[r]) continue;
        if (Math.hypot(pts[r][0] - pts[c][0], pts[r][2] - pts[c][2]) <= 2.5 * dx) { used[r] = 1; stack.push(r); }
      }
    }
    groups.push(g);
  }
  const lines = [];
  for (const g of groups) {
    // one point per bin across the wind: the highest
    const bins = new Map();
    for (const p of g) { const b = Math.round(p[3] / dx); const cur = bins.get(b); if (!cur || p[1] > cur[1]) bins.set(b, p); }
    const ord = [...bins.entries()].sort((p, q) => p[0] - q[0]).map(e => e[1]);
    let cur = [];
    const flush = () => { if (cur.length > 1) { let len = 0; for (let t = 1; t < cur.length; t++) len += Math.hypot(cur[t][0] - cur[t - 1][0], cur[t][2] - cur[t - 1][2]); if (len >= minLength) lines.push(cur.map(p => [p[0], p[1], p[2]])); } cur = []; };
    for (const p of ord) { if (cur.length && Math.hypot(p[0] - cur[cur.length - 1][0], p[2] - cur[cur.length - 1][2]) > 3 * dx) flush(); cur.push(p); }
    flush();
  }
  // smooth each line a little (positions and heights)
  return lines.map(l => l.map((p, t) => { const a2 = l[Math.max(0, t - 1)], b2 = l[Math.min(l.length - 1, t + 1)]; return [(a2[0] + 2 * p[0] + b2[0]) / 4, Math.max(p[1], (a2[1] + 2 * p[1] + b2[1]) / 4), (a2[2] + 2 * p[2] + b2[2]) / 4]; }));
}

// ---- one section: storm by storm, each storm's snow laid on the surface it finds, moving it along the growth vector g =
// (extend, thick) (downwind and up) where the wind slows near the edge: the lip's front grows out by up to `extend`, its top
// up by up to `thick`, both falling off with distance upwind of the edge (over `reach` m); the underside, facing away,
// gets none (it is sheltered). Between storms the hanging snow creeps down by sag * reach^2. Each storm's cells keep its
// time (strata). u runs along the lee normal from the crest, v up from it; profile(u) is the rock.
export function growSection(profile, o) {
  const c = o.cell, U0 = o.u0, U1 = o.u1, V0 = o.v0, V1 = o.v1, mem = o.mem ?? nodeMemory(undefined, 'cornice');
  const NU = Math.round((U1 - U0) / c), NV = Math.round((V1 - V0) / c);
  const occ = mem.alloc(Float32Array, NU * NV, "a section's cells").fill(-1);   // -2 rock, -1 air, >= 0 snow (arrival time)
  const tAt = col => profile(U0 + (col + 0.5) * c);
  for (let col = 0; col < NU; col++) {
    const t = tAt(col), slope = Math.abs(tAt(Math.min(NU - 1, col + 1)) - tAt(Math.max(0, col - 1))) / (2 * c);
    for (let row = 0; row < NV; row++) {
      const v = V0 + (row + 0.5) * c;
      if (v < t) occ[row * NU + col] = -2;
      // old snow already lying: a firm layer on the crest and the gentle windward slope
      else if (slope < 1.0 && U0 + (col + 0.5) * c <= 0.3 && v < t + o.base) occ[row * NU + col] = 0;
    }
  }
  const R = rng(o.seed);
  const snow = q => occ[q] >= 0;
  // (each storm's tops, every column's set afresh: one array for them all)
  const K = o.storms, sag = mem.alloc(Float32Array, NU, "a section's sag"), topOf = mem.alloc(Float32Array, NU, "a section's tops");
  for (let k = 1; k <= K; k++) {
    const time = k / K, storm = 0.6 + 0.8 * R();
    // the edge: the furthest snow at about the crest's level
    let crestV = -Infinity; for (let col = 0; col < NU; col++) for (let row = NV - 1; row >= 0; row--) if (snow(row * NU + col)) { crestV = Math.max(crestV, V0 + (row + 1) * c); break; }
    let front = 0; for (let row = 0; row < NV; row++) { if (V0 + (row + 0.5) * c < crestV - 1.5) continue; for (let col = NU - 1; col >= 0; col--) if (snow(row * NU + col)) { front = Math.max(front, U0 + (col + 1) * c); break; } }
    // the top thickens (snow within thick * w above the surface), the lip's upper front grows out (within extend * w of the
    // front, no more than `nose` m below the column's top): two dilations, by the weight of the slowing wind near the edge
    for (let col = 0; col < NU; col++) { let r = NV - 1; while (r >= 0 && !snow(r * NU + col)) r--; topOf[col] = r; }
    const add = [];
    for (let row = 0; row < NV; row++) for (let col = 0; col < NU; col++) {
      const q = row * NU + col; if (occ[q] !== -1) continue;
      const u = U0 + (col + 0.5) * c, w = Math.exp(-Math.max(0, front - u) / o.reach) * (1 + 0.3 * (R() - 0.5)) * storm;
      const up = Math.round(o.thick * w / c), out = Math.round(o.extend * w / c);
      let hit = false;
      // (snow builds on snow, and on the windward rock near the edge: the cornice's windward ramp; the lee's rock is
      // under the lip, sheltered)
      for (let k2 = 1; k2 <= up && !hit; k2++) { if (row - k2 < 0) break; const o2 = occ[(row - k2) * NU + col]; if (o2 >= 0 || (o2 === -2 && u <= 0.3)) hit = true; else if (o2 === -2) break; }
      for (let k2 = 1; k2 <= out && !hit; k2++) {
        const cc = col - k2; if (cc < 0) break;
        const o2 = occ[row * NU + cc];
        if (o2 >= 0 && (topOf[cc] - row) * c <= o.nose) hit = true;
        if (o2 !== -1) break;
      }
      if (hit) add.push(q);
    }
    for (const q of add) occ[q] = time;
    // creep: hanging snow (air under it in its column) sinks by sag * reach^2 a storm (warm snow more), reach past the rock
    let support = 0; for (let col = 0; col < NU; col++) if (U0 + (col + 0.5) * c <= 0 || tAt(col) > -1.0) support = col;
    for (let col = support + 1; col < NU; col++) {
      const reach = (col - support) * c;
      sag[col] += o.creep * reach * reach;
      while (sag[col] >= c) {
        sag[col] -= c;
        for (let row = 1; row < NV; row++) { const q = row * NU + col; if (snow(q) && occ[q - NU] === -1) { occ[q - NU] = occ[q]; occ[q] = -1; } }
      }
    }
  }
  // under the snow, a metre of the rock counts as snow too (a terrain drawn with relief of its own must not open gaps)
  for (let col = 0; col < NU; col++) {
    let r = 0; while (r < NV && occ[r * NU + col] === -2) r++;
    if (r >= NV || r === 0 || occ[r * NU + col] < 0) continue;
    for (let k = 1; k <= Math.round(1 / c) && r - k >= 0; k++) occ[(r - k) * NU + col] = 0;
  }
  return { occ, NU, NV };
}

// a signed distance (m, negative in the snow) from a section's snow cells, by two-pass chamfer, then smoothed
function sectionSdf(sec, c, mem) {
  const { occ, NU, NV } = sec, N = NU * NV, BIG = 1e6;
  const dist = inside => {
    const d = mem.alloc(Float32Array, N, "a section's distances");
    for (let q = 0; q < N; q++) d[q] = (occ[q] >= 0) === inside ? BIG : 0;
    const W1 = 1, W2 = Math.SQRT2;
    for (let r = 0; r < NV; r++) for (let u = 0; u < NU; u++) { const q = r * NU + u; let v = d[q]; if (!v) continue;
      if (u > 0) v = Math.min(v, d[q - 1] + W1); if (r > 0) { v = Math.min(v, d[q - NU] + W1); if (u > 0) v = Math.min(v, d[q - NU - 1] + W2); if (u < NU - 1) v = Math.min(v, d[q - NU + 1] + W2); } d[q] = v; }
    for (let r = NV - 1; r >= 0; r--) for (let u = NU - 1; u >= 0; u--) { const q = r * NU + u; let v = d[q]; if (!v) continue;
      if (u < NU - 1) v = Math.min(v, d[q + 1] + W1); if (r < NV - 1) { v = Math.min(v, d[q + NU] + W1); if (u < NU - 1) v = Math.min(v, d[q + NU + 1] + W2); if (u > 0) v = Math.min(v, d[q + NU - 1] + W2); } d[q] = v; }
    return d;
  };
  const out = dist(false), inn = dist(true), s = mem.alloc(Float32Array, N, "a section's distance field");
  for (let q = 0; q < N; q++) s[q] = (occ[q] >= 0 ? -(inn[q] - 0.5) : out[q] - 0.5) * c;
  // smooth (separable box, twice): the grains' roughness to a snow surface's
  const blur = (a, rad) => {
    const b = mem.alloc(Float32Array, N, "a section's blur");
    for (let r = 0; r < NV; r++) for (let u = 0; u < NU; u++) { let t = 0, n = 0; for (let k = -rad; k <= rad; k++) { const uu = u + k; if (uu >= 0 && uu < NU) { t += a[r * NU + uu]; n++; } } b[r * NU + u] = t / n; }
    for (let r = 0; r < NV; r++) for (let u = 0; u < NU; u++) { let t = 0, n = 0; for (let k = -rad; k <= rad; k++) { const rr = r + k; if (rr >= 0 && rr < NV) { t += b[rr * NU + u]; n++; } } a[r * NU + u] = t / n; }
  };
  blur(s, 2); blur(s, 2);
  return s;
}

const cornice = {
  name: 'cornice', version: 1, category: 'simulate',
  summary: "Overhanging snow cornices on lee crests, grown from the wind's snow in a voxel (signed-distance) layer: per section across each crest, storm by storm, layers laid where the wind slows near the edge (the top thickens, the lip's upper front grows out over the lee, the sheltered underside gets none) with creep that curls the hanging lip down; sections joined along the crest, scalloped, cut by a fracture crack behind the edge (no collapse), and meshed. Crests are found on the height field (local highs along the wind with a steep lee) or given as polylines. Points carry strata, crack, grow and root; detail.cornice lists each crest's sections (overhang, thickness, the crack's place).",
  inputs: { min: 1, max: 2, doc: "A height field with a 'height' layer (a drift result's 'deposit' layer sets where cornices grow bigger); optionally crest polylines to grow on." },
  settings: {
    field: { type: 'string', default: '', doc: 'Which field (default: the only one).' },
    toward: { type: 'number', default: 0, doc: 'Direction the prevailing wind blows toward, degrees (0 = +x, 90 = +z).' },
    windSpeed: { type: 'number', default: 15, min: 1, doc: 'The storms\' wind, m/s: how high the blowing snow rides and how flat it flies.' },
    temperature: { type: 'number', default: -8, doc: 'C: warmer snow sticks better and sags more (a curled lip).' },
    overhang: { type: 'number', default: 4, min: 0.2, max: 30, doc: 'Reach past the crest where the snow supply is greatest, m (others by their supply).' },
    minSlope: { type: 'number', default: 35, min: 10, max: 89, doc: 'A crest needs its lee to fall at least this steeply (deg) over `lee` m.' },
    lee: { type: 'number', default: 12, min: 1, doc: 'Distance over which the lee is measured, m.' },
    minLength: { type: 'number', default: 20, min: 0, doc: 'Shortest crest to grow on, m.' },
    spacing: { type: 'number', default: 3, min: 0.5, doc: 'Distance between grown sections along a crest, m.' },
    cell: { type: 'number', default: 0.1, min: 0.02, max: 1, doc: 'Section grid cell, m.' },
    voxel: { type: 'number', default: 0.25, min: 0.05, max: 2, doc: 'Mesh voxel, m.' },
    crack: { type: 'number', default: 0.6, min: 0, max: 1, doc: 'Share of the crests\' length with a fracture crack open.' },
    crackBack: { type: 'vec2', default: [1.2, 1.7], doc: 'Where the crack runs: this many overhangs back from the lip\'s edge (min, max along the crest).' },
    crackWidth: { type: 'vec2', default: [0.04, 0.16], doc: "The crack's width at the surface, m (min, max)." },
    crackDepth: { type: 'number', default: 0.7, min: 0.1, max: 1, doc: 'Share of the snow\'s thickness the crack goes down.' },
    layers: { type: 'int', default: 14, min: 1, max: 200, doc: 'Strata: storms that built it (for the material: strata * layers).' },
    minShare: { type: 'number', default: 0.3, min: 0, max: 1, doc: 'The least growth a section gets, as a share of the strongest (the drift\'s supply sets the rest): a whole crest catches some snow.' },
    seed: { type: 'int', default: 1 },
  },
  reads: ['field: height, deposit?', 'curves (optional)'], writes: ['polygons with points: strata, crack, grow, root, N', 'detail.cornice'],
  example: "g.cornice('cornices', blown, { toward: 0, windSpeed: 18, overhang: 4 })",
  pitfalls: [
    'Cornices sit on the height field: the snow is meshed down to a metre into the ground, so a terrain drawn with extra relief does not open gaps.',
    'Big crests make many triangles: about 2,000 per metre of crest at a voxel of 0.25 m; draw far cornices coarser (a larger voxel).',
  ],
  cook(ctx, [src, curves], s) {
    // (its working arrays on the node's account: the crest points' groups, the sections' cells, sags, tops and distance
    // fields (two a section kept, the rest made and dropped: all of them within four times what the plannedFits below
    // holds), and each crest's volume and its slots, the largest crest's once)
    const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'cornice');
    const [, f] = pickField(ctx, src, s.field);
    const [nx, nz] = f.dims, dx = f.dx, ox = f.origin[0], oz = f.origin[2], h = f.layer('height');
    const at = heightSampler(h, nx, nz, dx, ox, oz);
    const supply = f.layers.has('deposit') ? heightSampler(f.layer('deposit'), nx, nz, dx, ox, oz) : null;
    // crests
    let lines;
    if (curves?.primCount) {
      lines = [];
      const P = curves.P;
      for (let p = 0; p < curves.primCount; p++) { const a = curves.primStart[p], b = curves.primStart[p + 1]; const l = []; for (let v = a; v < b; v++) { const q = curves.vertPoint[v] * 3; l.push([P[q], P[q + 1], P[q + 2]]); } if (l.length > 1) lines.push(l); }
    } else lines = findCrests(h, nx, nz, dx, ox, oz, s.toward, { minSlope: s.minSlope, minLength: s.minLength, lee: s.lee, mem });
    const a = s.toward * Math.PI / 180, wx = Math.cos(a), wz = Math.sin(a);
    const sec = { cell: s.cell, u0: -6, u1: Math.max(10, s.overhang * 2.6), v0: -Math.max(12, s.overhang * 3), v1: Math.max(7, s.overhang * 1.4), base: 0.4, storms: s.layers, reach: 0.6 + 0.7 * s.overhang, nose: 0.3 + 0.3 * s.overhang, thick: 0, extend: 0, creep: 0 };
    // (held to the node's limits before any is made: the sections grown at the stations, each kept until the crests are
    // meshed, and the arrays one is grown in; and each crest's volume)
    const lens = lines.map(l => { let len = 0; for (let t = 1; t < l.length; t++) len += Math.hypot(l[t][0] - l[t - 1][0], l[t][2] - l[t - 1][2]); return len; });
    const secCells = Math.round((sec.u1 - sec.u0) / s.cell) * Math.round((sec.v1 - sec.v0) / s.cell), nStations = lens.reduce((t, len) => t + Math.max(2, Math.round(len / s.spacing) + 1), 0);
    const volume = len => [Math.max(2, Math.ceil((len + 2) / s.voxel) + 1), Math.ceil((sec.u1 - sec.u0) / s.voxel) + 1, Math.ceil((sec.v1 - sec.v0) / s.voxel) + 1];
    if (lines.length) plannedFits(ctx.limits, { values: (2 * nStations + 6) * secCells }, `cornice (${nStations} sections of ${secCells} cells)`);
    lens.forEach((len, ci) => { const [NS, NU, NV] = volume(len); plannedFits(ctx.limits, { values: NS * NU * NV }, `cornice (crest ${ci}: ${NS} x ${NV} x ${NU} voxels)`); });
    // per storm: out by extend, up by thick (a lip about 0.55 of its reach thick at the root), sag by the temperature
    const perStorm = scale => ({ extend: scale * s.overhang / s.layers, thick: scale * 1.1 * s.overhang / s.layers, creep: 0.05 * Math.exp((s.temperature + 8) / 6) / s.layers * 4 / Math.max(1, s.overhang) });
    // the work (CORNICE_WORK), on one count, each part before it is done: first all but the stations' growth (the stations
    // placed along each crest; the ten growths that calibrate the strongest section on the mean crest; each station's signed
    // distance; each crest's volume, voxel by voxel), then, once the calibration has found how strong the strongest is, the
    // stations' growth. A growth: storm by storm over its section's cells, each empty cell looking up and back as far as a
    // storm's snow can reach it (by the strongest wind near the edge), the creep's moves (a column's snow down a cell, the
    // most it can sag at the far end) and the rock's profile sampled (the mean crest's at every station)
    const NU = Math.round((sec.u1 - sec.u0) / s.cell), NV = Math.round((sec.v1 - sec.v0) / s.cell), W = CORNICE_WORK;
    const growth = (scale, prof) => {
      const st = perStorm(scale), up = Math.min(NV, Math.round(st.thick * 1.61 / s.cell)), back = Math.min(NU, Math.round(st.extend * 1.61 / s.cell));
      const moves = Math.max(0, NU - Math.round(-sec.u0 / s.cell)) * (s.layers * st.creep * sec.u1 ** 2 / s.cell + 1) * NV;
      return s.layers * (secCells * (W.cell + up + back) + NU * prof) + moves + secCells + NU * (3 * prof + Math.round(1 / s.cell));
    };
    const work = workCounter(ctx.limits, 'cornice', { where: 'cornice', product: `cell steps (${nStations} sections of ${NU} x ${NV} cells, ${s.layers} storms each)`, ask: 'A larger cell or voxel, fewer layers, a smaller overhang, a wider spacing, or fewer or shorter crests' });
    if (lines.length) {
      let along = 0, voxels = 0;
      lines.forEach((l, ci) => { const [NS, NU2, NV2] = volume(lens[ci]); voxels += NS * NU2 * NV2; along += Math.max(2, Math.round(lens[ci] / s.spacing) + 1) * 3 * l.length; });
      work.add(along + 10 * growth(4, W.profile * nStations) + nStations * W.sdf * secCells + W.voxel * voxels);
    }
    // stations along each crest, every `spacing` m, with the crest's frame
    const crests = lines.map(l => {
      const cum = [0]; for (let t = 1; t < l.length; t++) cum.push(cum[t - 1] + Math.hypot(l[t][0] - l[t - 1][0], l[t][2] - l[t - 1][2]));
      const len = cum[cum.length - 1], n = Math.max(2, Math.round(len / s.spacing) + 1);
      const along = d => { let t = 1; while (t < l.length - 1 && cum[t] < d) t++; const f2 = Math.min(1, Math.max(0, (d - cum[t - 1]) / Math.max(1e-9, cum[t] - cum[t - 1]))); return [0, 1, 2].map(k => l[t - 1][k] + (l[t][k] - l[t - 1][k]) * f2); };
      const stations = [];
      for (let q = 0; q < n; q++) {
        const d = len * q / (n - 1), p = along(d), p0 = along(Math.max(0, d - 2)), p1 = along(Math.min(len, d + 2));
        let tx = p1[0] - p0[0], tz = p1[2] - p0[2]; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
        let lx = -tz, lz = tx; if (lx * wx + lz * wz < 0) { lx = -lx; lz = -lz; }
        // the crest's top: the highest ground within a few metres across it
        let best = -Infinity, off = 0; for (let e = -4; e <= 4; e += 0.5) { const y = at(p[0] + lx * e, p[2] + lz * e); if (y > best) { best = y; off = e; } }
        stations.push({ d, at: [p[0] + lx * off, best, p[2] + lz * off], T: [tx, 0, tz], L: [lx, 0, lz] });
      }
      return { len, stations };
    });
    if (!crests.length) { const g = new Geometry(); g.detail.cornice = { crests: [], maxOverhang: 0 }; return g; }
    // supply per station: the drift's deposition just in the lee, else even
    for (const cr of crests) for (const st of cr.stations) {
      let sum = 0; if (supply) for (let e = 1; e <= 12; e++) sum += Math.max(0, supply(st.at[0] + st.L[0] * e, st.at[2] + st.L[2] * e));
      st.supply = supply ? sum : 1;
    }
    let maxSupply = 0; for (const cr of crests) for (const st of cr.stations) maxSupply = Math.max(maxSupply, st.supply);
    // the reach past the crest: the furthest snow at about the crest's level (not what lies far down the lee)
    const overhangOf = g2 => { let m = 0; for (let r = 0; r < g2.NV; r++) { if (sec.v0 + (r + 0.5) * s.cell < -1.5) continue; for (let u = 0; u < g2.NU; u++) if (g2.occ[r * g2.NU + u] >= 0) m = Math.max(m, sec.u0 + (u + 1) * s.cell); } return m; };
    const meanProfile = (() => { const st = crests.flatMap(c => c.stations); return u => { let t = 0; for (const p of st) t += at(p.at[0] + p.L[0] * u, p.at[2] + p.L[2] * u) - p.at[1]; return t / st.length; }; })();
    // calibrate the strongest section's growth to reach the overhang on the mean crest
    let lo = 0.2, hi = 4;
    for (let it = 0; it < 10; it++) { const mid = (lo + hi) / 2; const got = overhangOf(growSection(meanProfile, { ...sec, ...perStorm(mid), seed: s.seed, mem })); if (got >= s.overhang) hi = mid; else lo = mid; }
    const grainsMax = hi;
    { let units = 0; for (const cr of crests) for (const st of cr.stations) units += growth(grainsMax * (s.minShare + (1 - s.minShare) * Math.pow(st.supply / Math.max(maxSupply, 1e-12), 0.6)), W.profile); work.add(units); }
    // grow every station, keep its smoothed signed distance and its arrival times
    const V = s.voxel, rs = Math.max(1, Math.round(V / s.cell));
    let maxOver = 0;
    for (const cr of crests) {
      cr.stations.forEach((st, q) => {
        const prof = u => at(st.at[0] + st.L[0] * u, st.at[2] + st.L[2] * u) - st.at[1];
        const share = s.minShare + (1 - s.minShare) * Math.pow(st.supply / Math.max(maxSupply, 1e-12), 0.6);
        const g2 = growSection(prof, { ...sec, ...perStorm(grainsMax * share), seed: s.seed * 7919 + cr.stations.length, mem });
        st.sdf = sectionSdf(g2, s.cell, mem); st.occ = g2.occ; st.NU = g2.NU; st.NV = g2.NV;
        st.overhang = overhangOf(g2); maxOver = Math.max(maxOver, st.overhang);
        let thick = 0; { const u = Math.round((0 - sec.u0) / s.cell); for (let r = 0; r < g2.NV; r++) if (g2.occ[r * g2.NU + u] >= 0) thick += s.cell; } st.thickness = thick;
        st.prof = prof;
      });
    }
    // the 3D field per crest in its own frame: x along (s), y up (v), z across toward the lee (u); meshed by marching tets
    const R = rng(s.seed + 5);
    // (each crest's volume and its crack slots, one crest at a time: the largest crest's, once)
    mem.reserve(crests.reduce((m, cr) => { const [NS, NU2, NV2] = volume(cr.len); return Math.max(m, NS * NU2 * NV2 + 2 * NS); }, 0), "a crest's volume and its crack slots (the largest crest's)");
    const Pall = [], Tall = [], strata = [], crackA = [], growA = [], rootA = [];
    let base = 0;
    for (const [ci, cr] of crests.entries()) {
      // (the crest's volume, voxel by voxel: held to the node's limits above, before anything was grown)
      const S0 = -1, [NS, NU, NV] = volume(cr.len);
      const fld = new Field({ kind: 'volume', dims: [NS, NV, NU], origin: [S0 - V / 2, sec.v0 - V / 2, sec.u0 - V / 2], dx: V });
      const d = fld.addLayer('sdf', 1);
      const slotU = new Float32Array(NS), slotW = new Float32Array(NS);
      const st = cr.stations, sampleSec = (k, u, v) => {
        const g2 = st[k], fu = (u - sec.u0) / s.cell - 0.5, fv = (v - sec.v0) / s.cell - 0.5;
        const i = Math.max(0, Math.min(g2.NU - 2, Math.floor(fu))), j = Math.max(0, Math.min(g2.NV - 2, Math.floor(fv))), tu = Math.min(1, Math.max(0, fu - i)), tv = Math.min(1, Math.max(0, fv - j));
        const A = g2.sdf; return (A[j * g2.NU + i] * (1 - tu) + A[j * g2.NU + i + 1] * tu) * (1 - tv) + (A[(j + 1) * g2.NU + i] * (1 - tu) + A[(j + 1) * g2.NU + i + 1] * tu) * tv;
      };
      // the crack along the crest: where it is open, how far back, how wide
      // (open along the stretches where a noise along the crest is in its top `crack` share: that share of the length)
      const crackNoise = sv => fbm3(sv / 30, ci * 7.1, 0.5, { seed: s.seed + 3, octaves: 2 });
      const cn = []; for (let a2 = 0; a2 < NS; a2++) cn.push(crackNoise(S0 + a2 * V));
      const sorted = cn.slice().sort((p, q) => p - q), thr = s.crack >= 1 ? -Infinity : sorted[Math.min(NS - 1, Math.floor((1 - s.crack) * NS))];
      const crackOn = sv => s.crack > 0 && crackNoise(sv) >= thr;
      const stationAt = sv => { const k = Math.max(0, Math.min(st.length - 1, sv / Math.max(cr.len, 1e-9) * (st.length - 1))); return k; };
      for (let a2 = 0; a2 < NS; a2++) {
        const sv = S0 + a2 * V, kf = stationAt(sv), k0 = Math.min(st.length - 2, Math.floor(kf)), t = kf - k0;
        const scallop = 1 + 0.18 * fbm3(sv / 6, ci * 3.3, 0, { seed: s.seed, octaves: 2 });
        const over = st[k0].overhang * (1 - t) + st[k0 + 1].overhang * t;
        const back = (s.crackBack[0] + (s.crackBack[1] - s.crackBack[0]) * (0.5 + 0.5 * fbm3(sv / 17, 1.7, ci, { seed: s.seed + 9, octaves: 2 }))) * over;
        const uC = over - back + 0.25 * fbm3(sv / 4, 2.2, ci, { seed: s.seed + 11, octaves: 2 });
        const wC = s.crackWidth[0] + (s.crackWidth[1] - s.crackWidth[0]) * (0.5 + 0.5 * fbm3(sv / 9, 3.1, ci, { seed: s.seed + 13 }));
        const open = crackOn(sv) && over > 0.8;
        slotU[a2] = uC; slotW[a2] = open ? wC : 0;
        for (let c2 = 0; c2 < NU; c2++) {
          // (scalloped past the crest only, continuously: the reach scales, the root stays)
          const u = sec.u0 + c2 * V, us = u - Math.max(u, 0) * (1 - 1 / scallop);
          for (let b2 = 0; b2 < NV; b2++) {
            const v = sec.v0 + b2 * V;
            let val = (S0 + a2 * V < 0 || sv > cr.len) ? 1 : sampleSec(k0, us, v) * (1 - t) + sampleSec(k0 + 1, us, v) * t;
            val += 0.06 * fbm3(sv / 1.5, u / 1.5, v / 1.5, { seed: s.seed + 17, octaves: 2 });
            d[a2 + NS * (b2 + NV * c2)] = val;
          }
        }
        // the crack, column by column across the slot: find the snow's top at uC and cut down
        if (open) {
          const cIdx = Math.round((uC - sec.u0) / V);
          for (let c2 = Math.max(0, cIdx - 3); c2 <= Math.min(NU - 1, cIdx + 3); c2++) {
            const u = sec.u0 + c2 * V;
            let topB = -1, botB = -1; for (let b2 = NV - 1; b2 >= 0; b2--) { if (d[a2 + NS * (b2 + NV * c2)] < 0) { if (topB < 0) topB = b2; botB = b2; } else if (topB >= 0) break; }
            if (topB < 0) continue;
            const thick = (topB - botB + 1) * V, depth = thick * s.crackDepth;
            for (let b2 = botB; b2 <= topB; b2++) {
              const down = (topB - b2) * V; if (down > depth) continue;
              // (no narrower than the voxels can show: a crack under a voxel wide would not be cut at all)
              const half = Math.max(wC / 2, 0.6 * V) * (1 - down / depth) + 0.01;
              const slot = Math.abs(u - uC) - half;
              const q = a2 + NS * (b2 + NV * c2); d[q] = Math.max(d[q], -slot);
            }
          }
        }
      }
      // (the crest's mesh held to the node's limits as it is made; then, with the crests before it, its points (nine numbers
      // each, in plain arrays until the end) and triangles, before they are copied)
      const m = marchingTets(fld, 'sdf', 0, ctx.limits ?? GEO_LIMITS), np = base + m.P.length / 3, nt = Tall.length / 3 + m.T.length / 3;
      plannedFits(ctx.limits, { points: np, prims: nt, vertices: 3 * nt, values: 9 * np }, `cornice (crests 0 to ${ci}: ${np} points, ${nt} triangles)`);
      if (np > GEO_LIMITS.builder) overLimit(`cornice would make ${np} points (crests 0 to ${ci}), more than the ${GEO_LIMITS.builder} it may hold in plain arrays (GEO_LIMITS.builder)`, 'A larger voxel, or fewer or shorter crests.');
      // to the world: x (s) along the crest, y (v) up, z (u) to the lee, interpolating the frame between stations
      const toWorld = (sv, v, u) => {
        const kf = stationAt(sv), k0 = Math.min(st.length - 2, Math.floor(kf)), t = Math.min(1, Math.max(0, kf - k0)), A = st[k0], B = st[k0 + 1];
        const lin = (x, y) => x + (y - x) * t;
        const cx = lin(A.at[0], B.at[0]) + (sv - lin(A.d, B.d)) * lin(A.T[0], B.T[0]), cz = lin(A.at[2], B.at[2]) + (sv - lin(A.d, B.d)) * lin(A.T[2], B.T[2]);
        return [cx + u * lin(A.L[0], B.L[0]), lin(A.at[1], B.at[1]) + v, cz + u * lin(A.L[2], B.L[2])];
      };
      // handedness of (T, up, L): flip triangles if it is left-handed
      const T0 = st[0].T, L0 = st[0].L, flip = L0[0] * -T0[2] + L0[2] * T0[0] < 0;   // L . (T x up) < 0: left-handed
      const nV = m.P.length / 3;
      for (let q = 0; q < nV; q++) {
        const sv = m.P[q * 3], v = m.P[q * 3 + 1], u = m.P[q * 3 + 2];
        Pall.push(...toWorld(sv, v, u));
        // strata and growth: the arrival time of the nearest snow cell of the nearest station
        const kf = stationAt(sv), g2 = st[Math.round(kf)];
        const fu = Math.round((u - sec.u0) / s.cell - 0.5), fv = Math.round((v - sec.v0) / s.cell - 0.5);
        // (the mean arrival time of the snow within a few cells: smooth layers, not the cells' own steps)
        let tArr = -1, tSum = 0, tN = 0;
        for (let a3 = -4; a3 <= 4; a3++) for (let b3 = -4; b3 <= 4; b3++) {
          const uu = fu + a3, vv = fv + b3; if (uu < 0 || vv < 0 || uu >= g2.NU || vv >= g2.NV) continue;
          const o2 = g2.occ[vv * g2.NU + uu]; if (o2 >= 0) { tSum += o2; tN++; }
        }
        if (tN) tArr = tSum / tN;
        strata.push(Math.max(0, tArr));
        growA.push(Math.max(0, tArr));
        // the crack's walls: within a voxel of the cut
        const a3 = Math.max(0, Math.min(NS - 1, Math.round((sv - S0) / V)));
        crackA.push(slotW[a3] > 0 && Math.abs(u - slotU[a3]) < Math.max(slotW[a3] / 2, 0.6 * V) + V * 0.75 ? 1 : 0);
        const rootU = Math.min(u, 0), rootV = Math.min(v, (st[Math.round(kf)].prof(rootU)) - 0.3);
        rootA.push(...toWorld(sv, rootV, rootU));
      }
      for (let q = 0; q < m.T.length; q += 3) { if (flip) Tall.push(base + m.T[q], base + m.T[q + 2], base + m.T[q + 1]); else Tall.push(base + m.T[q], base + m.T[q + 1], base + m.T[q + 2]); }
      base += nV;
      void R;
    }
    const g = Geometry.fromPositions(Float32Array.from(Pall));
    const nT = Tall.length / 3, start = new Uint32Array(nT + 1), verts = Uint32Array.from(Tall);
    for (let k = 0; k <= nT; k++) start[k] = k * 3;
    g.setTopology(start, verts, new Uint8Array(nT).fill(1));
    g.points.set('strata', 'f32', 1, Float32Array.from(strata));
    g.points.set('grow', 'f32', 1, Float32Array.from(growA));
    g.points.set('crack', 'f32', 1, Float32Array.from(crackA));
    g.points.set('root', 'f32', 3, Float32Array.from(rootA));
    g.detail.cornice = {
      maxOverhang: maxOver, scale: grainsMax, layers: s.layers, triangles: nT,
      crests: crests.map(cr => ({ length: cr.len, stations: cr.stations.map(st => ({ at: st.at.map(v => +v.toFixed(3)), lee: [+st.L[0].toFixed(4), +st.L[2].toFixed(4)], overhang: +st.overhang.toFixed(3), thickness: +st.thickness.toFixed(3) })) })),
    };
    return g;
  },
};

export default [cornice];
