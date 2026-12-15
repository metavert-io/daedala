// snowcover and drift: snow on terrain and on meshes (src/solvers/snowpack.js on the GPU for height fields, flake paths by
// rays for meshes), with the wind from src/solvers/wind.js.
import { pickField } from './code.js';
import { trapGpuErrors } from '../host/gpu.js';
import { heightSampler } from '../solvers/wind.js';
import { newSnowDensity, reposeAngle } from '../solvers/snowpack.js';
import { meshTree, fieldTriangles, triGeo } from './occlusion.js';
import { rayBVH } from '../geo/bvh.js';
import { pointNormals } from './modify.js';
import { occlusionHash } from '../geo/occlude.js';
import { nodeMemory, plannedFits, plannedWork } from '../geo/limits.js';
import { windSolverBuffers } from './wind.js';
import { meshTriangles } from './obstacles.js';

// the most cells the wind's box may have: the wind op's own largest (its grids and the solver's live on the GPU)
const WIND_MAX_CELLS = 24e6;

// What the snowpack allocates for N cells, buffer by buffer, in values (src/solvers/snowpack.js createSnowpack, readback,
// totals): per cell the ground (copied), the snow's state twice and its slab and drift twice (vec4s), the snow in transport
// twice, the surface wind and exposure (a vec4), the depth, and the shedding both ways (vec4s): each on the GPU and in the
// array three.js keeps of it; the texture pages draw, on the GPU only (half-float RGBA: two values a cell; three.js keeps no
// copy of a storage texture). Read back: the state, the slab, the transport and the surface, and the thirteen layers sorted
// from them (a value a cell each); twice, since the end's are held while the totals read them all back again.
export function snowpackBuffers(N) {
  const both = (v, what) => [[v, `${what} on the GPU`], [v, `${what} (the array three.js keeps of it)`]];
  const read = when => [[4 * N, `state read back (${when})`], [4 * N, `slab and drift read back (${when})`], [N, `snow in transport read back (${when})`], [4 * N, `surface wind and exposure read back (${when})`],
    ...['swe', 'density', 'age', 'crust', 'slab', 'scour', 'deposit', 'mobile', 'depth', 'exposure', 'windX', 'windZ', 'sep'].map(k => [N, `${k} read back (${when})`])];
  return [
    ...both(N, 'ground'), ...both(4 * N, 'state'), ...both(4 * N, "state's second buffer"), ...both(4 * N, 'slab and drift'), ...both(4 * N, "slab and drift's second buffer"),
    ...both(N, 'snow in transport'), ...both(N, "snow in transport's second buffer"), ...both(4 * N, 'surface wind and exposure'), ...both(N, 'depth'),
    ...both(4 * N, 'shedding'), ...both(4 * N, "shedding's second buffer"), [2 * N, 'texture'],
    ...read('the end'), ...read('the totals'),
  ];
}

const common = {
  field: { type: 'string', default: '', doc: 'Which field (default: the only one).' },
  hours: { type: 'number', default: 12, min: 0, max: 2160, doc: 'How long it runs, hours (at most 90 days).' },
  dt: { type: 'number', default: 60, min: 0.01, doc: 'Time step, s (long steps are fine: the moving snow goes at most a cell a step).' },
  snowfall: { type: 'number', default: 2, min: 0, doc: 'Snowfall rate on open level ground, mm of water an hour (1 is light snow, 3 to 5 heavy).' },
  temperature: { type: 'number', default: -8, doc: 'Air temperature at height refY, C (sets new snow density, bonding, the angle of repose, settling).' },
  refY: { type: 'number', default: 0, doc: 'The height (m) at which temperature is given.' },
  lapse: { type: 'number', default: 6.5, min: 0, doc: 'Cooling with height, C per km.' },
  toward: { type: 'number', default: 0, doc: 'Direction the wind blows toward, degrees (0 = +x, 90 = +z).' },
  windSpeed: { type: 'number', default: 8, min: 0, doc: 'The free wind, m/s (0: calm, flakes fall straight down).' },
  stability: { type: 'number', default: 1.5, min: 0.1, max: 20, doc: "The wind's stability (see the wind op)." },
  windDx: { type: 'number', default: 0, min: 0, doc: "The wind solver's cell size, m (0: about 96 cells across, at least 4 snow cells)." },
  initial: { type: 'number', default: 0, min: 0, doc: "Snow already lying, m of water everywhere (or the input's 'swe' layer, if it has one)." },
  density: { type: 'number', default: 250, min: 50, max: 600, doc: 'Density of the snow already lying, kg/m^3.' },
  age: { type: 'number', default: 720, min: 0, doc: 'Age of the snow already lying, hours (older snow is bonded and harder to lift).' },
  repose: { type: 'number', default: 0, min: 0, max: 89, doc: 'Angle of repose, deg (0: by temperature and packing, 40 wet to 50 cold to 55 wind-packed).' },
  plaster: { type: 'number', default: 0.03, min: 0, doc: 'Snow left plastered on slopes steeper than repose, m deep.' },
  fallSpeed: { type: 'number', default: 1, min: 0.1, max: 10, doc: 'Flakes\' fall speed, m/s (dendrites 0.5 to 1, rimed 1 to 2, graupel 2 to 3).' },
  rays: { type: 'int', default: 8, min: 1, max: 64, doc: 'Flake paths traced back from each cell or point.' },
  turbulence: { type: 'number', default: 0.25, min: 0, max: 1, doc: 'Spread of the flake paths (turbulent wobble), radians, roughly.' },
  edges: { type: 'enum', values: ['open', 'periodic'], default: 'open', doc: "'open': snow drifts in over the upwind edges as the edge cells would send it and out over the downwind ones; 'periodic': what leaves one side enters the other (exact mass checks)." },
  fetch: { type: 'number', default: 40, min: 0.1, doc: 'Distance over which moving snow picks up toward its load, m.' },
  settle: { type: 'number', default: 12, min: 0.1, doc: 'Distance over which moving snow drops out when the wind slackens, m.' },
  crustTime: { type: 'number', default: 12, min: 0.01, doc: 'Hours of wind above the threshold to form a full wind crust.' },
  ddf: { type: 'number', default: 5, min: 0, doc: 'Melt: mm of water a degree C above freezing a day (snow 3 to 6, firn and ice more).' },
  sunMelt: { type: 'number', default: 4, min: 0, doc: 'Melt in sunshine: mm of water a day on a slope square to the sun (south-facing slopes most), when the air is near or above freezing.' },
  sun: { type: 'vec3', default: [0, 0.8, 0.6], doc: "The sun's mean direction for melt (the season's midday sun; +z is south)." },
};

// The snowpack's work, as its run does it: steps of dt over the hours, each a pass over the field's cells (and at least
// SNOW_CELLS_FLOOR's worth: a small field's step costs its dispatches all the same). Held to WORK_LIMITS.snowSteps.
export const SNOW_CELLS_FLOOR = 65536;
export const snowSteps = s => Math.round(s.hours * 3600 / s.dt);
export const snowWork = (steps, cells) => steps * Math.max(cells, SNOW_CELLS_FLOOR);

// the height-field run: the wind (if any), then the snowpack for `hours`
async function runField(ctx, src, s, drift) {
  const g = src.clone();
  const [, f] = pickField(ctx, g, s.field);
  if (f.kind !== 'height' || !f.layers.has('height')) ctx.fail('missing_layer', "Snow needs a height field with a 'height' layer.");
  const [nx, nz] = f.dims, dx = f.dx, ox = f.origin[0], oz = f.origin[2], h = f.layer('height'), N = nx * nz;
  // the wind's box, counted before anything is made or the GPU is asked for: a fine windDx over a wide field asks for
  // trillions of cells, and the ground under every column of them first
  const W = nx * dx, D = nz * dx;
  let box = null;
  if (s.windSpeed > 0) {
    const wdx = s.windDx > 0 ? s.windDx : Math.max(4 * dx, Math.max(W, D) / 96), wdy = wdx / 2;
    const even8 = v => Math.max(8, Math.ceil(v / 8) * 8), WX = even8(W / wdx), WZ = even8(D / wdx);
    let lo = Infinity, hi = -Infinity; for (const v of h) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const bottom = lo - wdy, WY = even8((hi + Math.max(300, 0.6 * (hi - lo)) - bottom) / wdy), cells = WX * WY * WZ;
    if (!(cells <= WIND_MAX_CELLS)) ctx.fail('too_big', `The wind's box would have ${cells < 1e12 ? `${(cells / 1e6).toFixed(1)} million` : cells.toPrecision(3)} cells (${WX} x ${WY} x ${WZ} at a windDx of ${wdx} m), more than ${WIND_MAX_CELLS / 1e6} million.`, { hint: 'Give a larger windDx (0: about 96 cells across the field).' });
    box = { wdx, wdy, WX, WY, WZ, org: [ox + W / 2 - WX * wdx / 2, bottom, oz + D / 2 - WZ * wdx / 2] };
  }
  // (and the layers the field comes out with, the ones it has and the ones the run adds, one number a cell each)
  const adds = ['snow', 'swe', 'density', 'age', 'crust', 'slab', 'exposure', 'change', 'scour', 'deposit', ...(box ? ['windX', 'windZ', 'sep'] : [])].filter(k => !f.layers.has(k)).length;
  plannedFits(ctx.limits, { values: (f.layers.size + adds) * N }, `${drift ? 'drift' : 'snowcover'} (${f.layers.size + adds} layers of ${nx} x ${nz} cells)`);
  // (the work: every step over every cell, held to its budget before anything is made or the GPU is asked for; a small
  // field still costs each step its dispatches, as much as 65,536 cells)
  const steps = snowSteps(s);
  plannedWork(ctx.limits, 'snowSteps', snowWork(steps, N), { where: drift ? 'drift' : 'snowcover', product: `steps x cells (${steps} steps of ${s.dt} s over ${s.hours} hours, x ${N} cells${N < SNOW_CELLS_FLOOR ? `, counted as ${SNOW_CELLS_FLOOR}` : ''})`, ask: 'Fewer hours, a longer dt or a coarser field' });
  // (and what it holds while it runs, before anything is made or the GPU is asked for: the wind solver's buffers for its box
  // (none read back), and the snowpack's for the field, with the arrays three.js keeps of them and what is read back)
  const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, drift ? 'drift' : 'snowcover');
  if (box) for (const [v, what] of windSolverBuffers(box.WX, box.WY, box.WZ, false, { readback: false })) mem.reserve(v, `the wind solver's ${what} (a box of ${box.WX} x ${box.WY} x ${box.WZ} cells)`);
  for (const [v, what] of snowpackBuffers(N)) mem.reserve(v, `the snowpack's ${what} (${nx} x ${nz} cells)`);
  // (and the arrays handed to them, which they copy: the wind's ground, a value a column of its box, and the snow at the start)
  if (box) mem.reserve(box.WX * box.WZ, "the wind's ground (a value a column of its box)");
  mem.reserve(N, 'the snow at the start');
  const gpu = await ctx.gpu();
  const { createWind } = await import('../solvers/wind.js');
  const { createSnowpack } = await import('../solvers/snowpack.js');
  let wind = null;
  if (box) {
    const { wdx, wdy, WX, WY, WZ, org } = box;
    const at = heightSampler(h, nx, nz, dx, ox, oz), ground = new Float32Array(WX * WZ);
    for (let k = 0; k < WZ; k++) for (let i = 0; i < WX; i++) ground[k * WX + i] = at(org[0] + (i + 0.5) * wdx, org[2] + (k + 0.5) * wdx);
    wind = createWind(gpu.renderer, { nx: WX, ny: WY, nz: WZ, dx: wdx, dy: wdy, origin: org, ground, stability: s.stability, speed: s.windSpeed, profile: { z0: 0.001, depth: 100 }, sides: s.edges === 'periodic' ? 'closed-z' : 'open' });
  }
  const initial = f.layers.has('swe') ? Float32Array.from(f.layer('swe')) : new Float32Array(N).fill(s.initial);
  const pack = createSnowpack(gpu.renderer, {
    nx, nz, dx, origin: [ox, oz], ground: h, wind, swe: initial, density: s.density, age: s.age * 3600, edges: s.edges, temperature: s.temperature,
    refY: s.refY, lapse: s.lapse, fallSpeed: s.fallSpeed, rays: s.rays, turbulence: s.turbulence, fetch: s.fetch, settle: s.settle, plaster: s.plaster,
    repose: s.repose, crustTime: s.crustTime * 3600, ddf: s.ddf / 1000 / 86400, sunMelt: s.sunMelt / 1000 / 86400, sun: s.sun,
  });
  pack.U.snowfall.value = s.snowfall / 1000 / 3600;
  pack.U.windSpeed.value = s.windSpeed;
  pack.U.drift.value = drift ? 1 : 0;
  pack.U.gustOn.value = 0;
  let start, end, r;
  const t0 = performance.now();
  await trapGpuErrors(gpu, 'the snowpack', async () => {
    if (wind) wind.solve({ toward: s.toward });
    pack.prepare();
    start = await pack.totals();
    for (let k = 0; k < steps; k++) { pack.step(s.dt); if (k % 200 === 199) await gpu.device.queue.onSubmittedWorkDone(); }
    r = await pack.readback();
    end = await pack.totals();
  });
  const ms = performance.now() - t0;
  // what fell: the rate times each cell's exposure times the time (mass in, kg)
  let fallen = 0; for (let c = 0; c < N; c++) fallen += r.exposure[c];
  fallen *= s.snowfall / 1000 / 3600 * steps * s.dt * 1000 * dx * dx;
  // the snow still moving at the end settles where it is
  const swe = new Float32Array(N), depth = new Float32Array(N), change = new Float32Array(N);
  let maxD = 0, meanD = 0;
  for (let c = 0; c < N; c++) {
    swe[c] = r.swe[c] + r.mobile[c];
    depth[c] = swe[c] * 1000 / Math.max(r.density[c], 50);
    change[c] = swe[c] - initial[c] - r.exposure[c] * s.snowfall / 1000 / 3600 * steps * s.dt;
    if (!Number.isFinite(depth[c])) ctx.fail('sim_diverged', `The snow became ${depth[c]} at cell ${c}.`);
    maxD = Math.max(maxD, depth[c]); meanD += depth[c] / N;
  }
  f.setLayer('snow', depth); f.setLayer('swe', swe); f.setLayer('density', Float32Array.from(r.density)); f.setLayer('age', Float32Array.from(r.age, v => v / 3600));
  f.setLayer('crust', Float32Array.from(r.crust)); f.setLayer('slab', Float32Array.from(r.slab)); f.setLayer('exposure', Float32Array.from(r.exposure));
  f.setLayer('change', change);
  f.setLayer('scour', Float32Array.from(change, v => Math.max(0, -v))); f.setLayer('deposit', Float32Array.from(change, v => Math.max(0, v)));
  if (wind) { f.setLayer('windX', Float32Array.from(r.windX, v => v * s.windSpeed)); f.setLayer('windZ', Float32Array.from(r.windZ, v => v * s.windSpeed)); f.setLayer('sep', Float32Array.from(r.sep)); }
  const startMass = start.bed + start.mobile, endMass = end.bed + end.mobile;
  g.detail.snow = {
    hours: s.hours, steps, drift, wind: wind ? { toward: s.toward, speed: s.windSpeed, dims: wind.dims, dx: wind.dx } : null,
    mass: { start: startMass, fallen, end: endMass, mobile: end.mobile, error: endMass - startMass - fallen, relError: (endMass - startMass - fallen) / Math.max(startMass + fallen, 1e-9) },
    depth: { mean: meanD, max: maxD }, ms: Math.round(ms),
  };
  return g;
}

// The mesh run's rays (geo/limits.js WORK_LIMITS.snowRays, whatever the hours): from every point, `rays` flake paths, each
// tested against every occluder until one blocks it; and four for each triangle put in an occluder's ray tree (a height
// field's made into triangles first: about a microsecond and a half each, a ray a few hundred nanoseconds).
// occluders: [{ nt (its triangles) }]
export const snowRayWork = (points, rays, occluders) => points * rays * occluders.length + 4 * occluders.reduce((t, q) => t + q.nt, 0);
// the cells of a height field fieldTriangles (occlusion.js) makes its points of within a box, every cell: [columns, rows]
const fieldCells = (f, box) => {
  const [nx, nz] = f.dims;
  const i0 = Math.max(0, Math.floor((box[0] - f.origin[0]) / f.dx)), i1 = Math.min(nx - 1, Math.ceil((box[3] - f.origin[0]) / f.dx));
  const k0 = Math.max(0, Math.floor((box[2] - f.origin[2]) / f.dx)), k1 = Math.min(nz - 1, Math.ceil((box[5] - f.origin[2]) / f.dx));
  return [i1 >= i0 ? i1 - i0 + 1 : 1, k1 >= k0 ? k1 - k0 + 1 : 1];
};
// What a ray tree over nt triangles holds once built (geo/bvh.js buildBVH): its triangles reordered, their order, its nodes'
// bounds and links (at most two nodes a triangle); and what is made and dropped as it is built: the triangles it is built
// from, their centres and boxes, the nodes' arrays before they are cut to size, and the polygons as triangles (or a height
// field's points and corners in plain arrays and its triangles' topology). In values, array by array.
const treeKept = nt => [[9 * nt, 'triangles'], [nt, 'order'], [12 * nt + 6, 'bounds'], [4 * nt + 2, 'links']];
const treeBuilding = (nt, verts) => [[9 * nt, 'triangles it is built from'], [3 * nt, "triangles' centres"], [6 * nt, "triangles' boxes"], [12 * nt + 12, "nodes' bounds"], [4 * nt + 4, "nodes' links"],
  ...(verts === undefined ? [[4 * nt, 'polygons as triangles']] : [[9 * verts, "height field's points"], [20 * nt, "height field's corners (plain arrays)"], [4.25 * nt + 1, "height field's topology"], [4 * nt, 'its triangles']])];
const sum = list => list.reduce((t, [v]) => t + v, 0);

// the mesh run: per point, flake paths back up through a uniform wind against the scene's triangles
function runMesh(ctx, inputs, s) {
  const [target, ...rest] = inputs;
  const n = target.pointCount;
  // (the work: every point's density settled in steps of ten minutes over the hours, held to its budget first)
  const settles = Math.ceil(s.hours * 3600 / 600);
  plannedWork(ctx.limits, 'snowMesh', n * settles, { where: 'snowcover', product: `point-settling steps (${n} points x ${settles} steps of ten minutes over ${s.hours} hours)`, ask: 'Fewer hours, or fewer points' });
  // (and the rays, whatever the hours: the occluders planned before any is built, as addGeo below builds them: each input's
  // closed polygons, and its height fields within the points' bounds grown by the distance)
  {
    const P0 = target.P, b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = 0; i < n * 3; i += 3) for (let c = 0; c < 3; c++) { b[c] = Math.min(b[c], P0[i + c]); b[3 + c] = Math.max(b[3 + c], P0[i + c]); }
    const m = s.distance, grown = [b[0] - m, b[1] - m, b[2] - m, b[3] + m, b[4] + m, b[5] + m], plan = [];
    const planGeo = (geo, label) => {
      if (geo.primCount) { const nt = meshTriangles(geo); if (nt) plan.push({ nt, label }); }
      for (const [k, f] of geo.fields) if (f.kind === 'height' && f.layers.has('height')) { const [cols, rows] = fieldCells(f, grown), nt = 2 * (cols - 1) * (rows - 1); if (nt) plan.push({ nt, verts: cols * rows, label: `${label}.${k}` }); }
    };
    planGeo(target, 'the mesh'); rest.forEach((geo, i) => planGeo(geo, `input ${i + 2}`));
    const built = plan.reduce((t, q) => t + q.nt, 0);
    plannedWork(ctx.limits, 'snowRays', snowRayWork(n, s.rays, plan), { where: 'snowcover', product: `ray casts (${n} points x ${s.rays} rays x ${plan.length} occluders, and four for each of their ${built} triangles put in a ray tree)`, ask: 'Fewer rays, fewer points, or occluders with fewer triangles (a height field cut nearer the points: a shorter distance)' });
    // (what it makes: the mesh with its normals, if it has none, and the four attributes, one number a point each)
    let held = 0;
    for (const t of [target.points, target.verts, target.prims]) for (const a of t.map.values()) held += a.data.length;
    for (const f of target.fields.values()) { if (!f.layers.size) held += f.count ?? 0; for (const d of f.layers.values()) held += d.length; }
    if (target.frames) { held += target.frames.times?.length ?? 0; for (const a of target.frames.attribs?.values() ?? []) held += a.data.length; }
    held += (target.points.has('N') ? 0 : 3 * n) + ['snow', 'swe', 'density', 'exposure'].filter(k => !target.points.has(k)).length * n;
    plannedFits(ctx.limits, { values: held }, `snowcover (the mesh's ${held} values with its snow)`);
    // (and what it holds while it casts them, before any tree is built: every tree as it is kept, and the largest one's
    // building once: they are built one at a time)
    if (plan.length) {
      const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'snowcover');
      for (const q of plan) for (const [v, what] of treeKept(q.nt)) mem.reserve(v, `${q.label}'s ray tree (${q.nt} triangles): its ${what}`);
      const big = plan.reduce((a, q) => (sum(treeBuilding(q.nt, q.verts)) > sum(treeBuilding(a.nt, a.verts)) ? q : a));
      for (const [v, what] of treeBuilding(big.nt, big.verts)) mem.reserve(v, `${big.label}'s ray tree as it is built (${big.nt} triangles): the ${what}`);
    }
  }
  const g = target.clone(), P = g.P;
  let N; if (g.points.has('N')) N = g.points.data('N'); else { N = pointNormals(g); g.points.set('N', 'f32', 3, N); }
  let box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n * 3; i += 3) for (let c = 0; c < 3; c++) { box[c] = Math.min(box[c], P[i + c]); box[3 + c] = Math.max(box[3 + c], P[i + c]); }
  const m = s.distance, grown = [box[0] - m, box[1] - m, box[2] - m, box[3] + m, box[4] + m, box[5] + m];
  const occ = [];
  const addGeo = geo => {
    if (geo.primCount) { const q = meshTree(geo); if (q.triangles) occ.push(q); }
    for (const [, f] of geo.fields) if (f.kind === 'height' && f.layers.has('height')) { const { P: FP, tris } = fieldTriangles(f, 1, grown); if (tris.length) occ.push(meshTree(triGeo(FP, tris))); }
  };
  addGeo(g); rest.forEach(addGeo);
  const a = s.toward * Math.PI / 180, wv = [Math.cos(a) * s.windSpeed * 0.8, -s.fallSpeed, Math.sin(a) * s.windSpeed * 0.8];
  const wl = Math.hypot(...wv), d0 = wv.map(v => v / wl);   // the flakes' direction of travel
  const hit = { t: 0, k: -1, u: 0, v: 0 };
  const secs = s.hours * 3600, rate = s.snowfall / 1000 / 3600;
  const attr = k => g.points.add(k, 'f32', 1).data;
  const snow = attr('snow'), swe = attr('swe'), dens = attr('density'), expo = attr('exposure');
  let lit = 0;
  for (let i = 0; i < n; i++) {
    const px = P[i * 3], py = P[i * 3 + 1], pz = P[i * 3 + 2];
    let nx = N[i * 3], ny = N[i * 3 + 1], nz = N[i * 3 + 2]; const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
    let e = 0;
    for (let r = 0; r < s.rays; r++) {
      const j = [0, 1, 2].map(q => (occlusionHash(i * 31 + r, q + 7) - 0.5) * 2 * s.turbulence);
      let dx = d0[0] + j[0], dy = d0[1] + j[1], dz = d0[2] + j[2]; const l = Math.hypot(dx, dy, dz); dx /= l; dy /= l; dz /= l;
      const facing = -(dx * nx + dy * ny + dz * nz);   // the flakes meet the surface (per square metre of it)
      if (facing <= 0) continue;
      let open = true;
      const ox = px + nx * 0.02, oy = py + ny * 0.02, oz = pz + nz * 0.02;
      for (const q of occ) if (rayBVH(q.bvh, ox, oy, oz, -dx * m, -dy * m, -dz * m, 0, 1, null, 0, hit) >= 0) { open = false; break; }
      if (open) e += Math.min(3, facing / Math.max(-dy, 0.05));
    }
    e /= s.rays;
    // shedding: steeper than repose keeps only a plaster (on the windward side, where the wind presses it on)
    const T = Math.min(s.temperature - (py - s.refY) * s.lapse / 1000, 0), rep = s.repose > 0 ? s.repose : reposeAngle(T, s.windSpeed > 10 ? 0.5 : 0);
    const slope = Math.acos(Math.max(-1, Math.min(1, ny))) * 180 / Math.PI;
    const stays = slope < rep - 4 ? 1 : slope > rep + 4 ? 0 : (rep + 4 - slope) / 8;
    // density: new snow's, settled over the hours (the snowpack's law, by Euler steps of ten minutes)
    let rho = newSnowDensity(T, s.windSpeed), w = rate * secs * e * stays;
    const plasterSwe = e > 0 && slope >= rep - 4 ? s.plaster * rho / 1000 * Math.min(1, e) : 0;
    w = Math.max(w, Math.min(plasterSwe, rate * secs * e));
    for (let t = 0; t < secs; t += 600) {
      const comp = w * 0.5 * 0.0013 * rho * Math.exp(0.08 * T) * Math.exp(-0.021 * rho), meta = rho * 2.8e-6 * Math.exp(0.04 * T) * (rho < 150 ? 1 : Math.exp(-0.046 * (rho - 150)));
      rho = Math.min(550, rho + 600 * (comp + meta));
    }
    swe[i] = w; dens[i] = rho; expo[i] = e; snow[i] = w * 1000 / rho;
    if (snow[i] > 0.005) lit++;
  }
  g.detail.snow = { mesh: true, points: n, covered: lit / Math.max(n, 1), hours: s.hours, direction: d0 };
  return g;
}

const snowcover = {
  name: 'snowcover', version: 1, category: 'simulate',
  summary: "Snowfall building up on terrain or meshes: each surface gets the share of falling flakes that reach it through the wind (flake paths traced back to the open sky: Fearing's fallen snow), times the flux its tilt meets; snow sheds off slopes steeper than the angle of repose (40 deg wet, 50 cold, 55 wind-packed) and piles at their feet; it settles and densifies with time and its own weight. Height fields run on the GPU (daedala/solvers/snowpack, the same live in pages) with the wind solved over them; meshes (rock faces, ledges, seracs, anchors) by rays. Layers or point attributes: snow (depth m), swe, density, exposure (and age, crust, slab, change on fields). drift does the same with the wind moving the snow.",
  inputs: { min: 1, max: 16, doc: "A height field with a 'height' layer, or a mesh (its points, with normals N or from its polygons) and then occluders (meshes, height fields)." },
  settings: { ...common, drift: { type: 'bool', default: false, doc: 'Let the wind move the snow (the drift op is this with true).' }, distance: { type: 'number', default: 200, min: 1, doc: 'Meshes: how far a flake path is followed back, m.' } },
  reads: ['field: height, swe?', 'points: P, N?'], writes: ['field: snow, swe, density, age, crust, slab, exposure, change, scour, deposit, windX?, windZ?, sep?', 'points: snow, swe, density, exposure', 'detail.snow'],
  example: "g.snowcover('snowed', mountain, { hours: 24, snowfall: 2, windSpeed: 6, toward: 0, temperature: -6, refY: 3000 })",
  pitfalls: [
    'A mesh is measured point by point: give it points where snow should differ (ledges, edges); a coarse face gets one value per corner.',
    'Meshes see a uniform wind (the flakes travel straight); height fields see the solved wind, lee eddies included.',
    'Cells steeper than repose keep only the plaster: a height field\'s cliffs look bare. Draw real faces as meshes.',
  ],
  cook: async (ctx, inputs, s) => {
    const first = inputs[0];
    const hasField = [...first.fields.values()].some(f => f.kind === 'height');
    if (!hasField && first.pointCount) return runMesh(ctx, inputs, s);
    return runField(ctx, first, s, s.drift);
  },
};

const drift = {
  name: 'drift', version: 1, category: 'simulate',
  summary: "Wind moving snow over terrain, on the GPU (daedala/solvers/snowpack): snow lifts where the 10 m wind passes its threshold (about 4.5 m/s for new snow, to 8 to 10 for bonded old snow, more on crust: Li and Pomeroy), moves as saltation and suspension (Pomeroy and Gray), scours windward slopes and crests to wind crust and then the bed, and is laid down where the wind slackens: in the lee of crests (the separation bubble's back-flow carries it to the crest's foot), in hollows, as pillows and wind slabs. Mass is conserved exactly (periodic edges) or to what crosses the edges. Snowfall, shedding and settling run as in snowcover. Layers: snow, swe, density, crust, slab, scour, deposit, change, exposure, windX, windZ, sep.",
  inputs: { min: 1, max: 1, doc: "A height field with a 'height' layer (and optionally 'swe', the snow lying)." },
  settings: { ...common, hours: { ...common.hours, default: 6 }, snowfall: { ...common.snowfall, default: 0 }, windSpeed: { ...common.windSpeed, default: 15 }, initial: { ...common.initial, default: 0.1 }, age: { ...common.age, default: 0 }, density: { ...common.density, default: 120 } },
  reads: ['field: height, swe?'], writes: ['field: snow, swe, density, age, crust, slab, exposure, change, scour, deposit, windX, windZ, sep', 'detail.snow'],
  example: "g.drift('blown', ridge, { hours: 6, windSpeed: 18, toward: 0, initial: 0.1, temperature: -10 })",
  pitfalls: [
    'Fresh snow (age 0) drifts in a moderate wind; month-old bonded snow needs a gale. Set age for the snow you mean.',
    'Open edges let the snow beyond the edge drift in as the edge itself would send it: an edge across a ridge leaks. Leave flat margins, or use periodic edges for checks.',
  ],
  cook: async (ctx, [src], s) => runField(ctx, src, s, true),
};

export default [snowcover, drift];
