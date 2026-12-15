// occlusion: how much of the sky each point or each ground cell sees (ambient occlusion, sky visibility), by rays against
// the scene: what a renderer's AO bake gives, for pages to darken creases, the ground under a stone or a tree, the inside of a
// crown, and for snow and moss to know what is open.
//
// For every point of the first input (a mesh's points, with their normals) or every cell of its height field, `rays` rays
// leave over the hemisphere round the normal, cosine-weighted (stratified on a spiral, turned by a hash of the place so
// neighbours do not band), and each is tested against the occluders: the other inputs (meshes and height fields; the first
// input itself unless self is false). A ray that meets something within `distance` is blocked, by `soft` either fully or
// less the further away it meets it; an input can be given an opacity (leaves let some sky through). The result is the
// share of the sky seen, 0..1, written as a point attribute or a field layer.
import { Geometry, triangulate } from '../geo/geometry.js';
import { buildBVH } from '../geo/bvh.js';
import { seenBy, seenRange, hemisphere } from '../geo/occlude.js';
import { fail } from '../errors.js';
import { nodeMemory, plannedFits, plannedWork } from '../geo/limits.js';
import * as SH from './shapes.js';

// Big jobs are shared among worker threads (the same arithmetic in each, so the same numbers): DAEDALA_THREADS sets how
// many (1: none), by default one fewer than the cores, at most 8; below MIN_RAYS rays (DAEDALA_THREADS_MIN overrides it,
// for tests) a job stays on this thread.
const MIN_RAYS = () => (process.env.DAEDALA_THREADS_MIN !== undefined && Number.isFinite(Number(process.env.DAEDALA_THREADS_MIN)) ? Number(process.env.DAEDALA_THREADS_MIN) : 3e5);
async function threads() {
  const env = Number(process.env.DAEDALA_THREADS);
  if (Number.isInteger(env) && env >= 1) return env;
  try { const os = await import('node:os'); return Math.max(1, Math.min(8, (os.availableParallelism?.() ?? os.cpus().length) - 1)); } catch { return 1; }
}
// the triangles of a geometry's closed polygons, in a ray tree
export function meshTree(g) {
  const P = g.P, { tri, prim } = triangulate(g), nt = prim.length, T = new Float32Array(nt * 9);
  for (let k = 0; k < nt * 3; k++) { const p = g.vertPoint[tri[k]] * 3; T[3 * k] = P[p]; T[3 * k + 1] = P[p + 1]; T[3 * k + 2] = P[p + 2]; }
  return { bvh: buildBVH(T), triangles: nt };
}
// seen() over every query: here, or shared among worker threads when the job is big. mem: the node's account, for the
// results and the shared copies (counted whether or not threads take the job, so whether a node fits never depends on the
// machine): the trees' arrays, the queries and the results, and the directions
async function measureAll(occ, dirs, o, Q, total, mem) {
  for (const q of occ) mem.reserve(q.bvh.tris.length + q.bvh.bounds.length + q.bvh.links.length, `the shared copy of ${q.label}'s ray tree`);
  mem.reserve(2 * Q.length + 2 * total + 2 * dirs.length + 1, 'the shared copies of the queries, results and directions');
  const out = mem.alloc(Float64Array, total, 'the results'), work = total * o.rays * occ.length, n = work >= MIN_RAYS() ? Math.min(await threads(), Math.ceil(total / 64)) : 1;
  let Worker = null;
  if (n > 1 && typeof SharedArrayBuffer !== 'undefined') { try { ({ Worker } = await import('node:worker_threads')); } catch { /* a page: no threads */ } }
  if (!Worker) { const counter = { rays: 0 }; seenRange(seenBy(occ, dirs, o, counter), Q, out, 0, total); return { out, rays: counter.rays }; }
  const share = a => { const b = new SharedArrayBuffer(a.byteLength); new a.constructor(b).set(a); return b; };
  const occluders = occ.map(q => ({ opacity: q.opacity, nodes: q.bvh.nodes, tris: share(q.bvh.tris), bounds: share(q.bvh.bounds), links: share(q.bvh.links) }));
  const qs = share(Q), res = new SharedArrayBuffer(total * 8), next = new SharedArrayBuffer(4), chunk = Math.max(16, Math.min(1024, Math.ceil(total / (n * 16))));
  const data = { occluders, dirs: share(dirs), o, queries: qs, results: res, next, chunk, total };
  // (one a worker thread: the machine's threads, at most eight unless DAEDALA_THREADS asks for more; nothing a setting sizes)
  const runs = [];
  for (let k = 0; k < n; k++) runs.push(new Promise((resolve, reject) => {
    const w = new Worker(new URL('../geo/occlude-worker.js', import.meta.url), { workerData: data });
    w.once('message', m => resolve(m.rays)); w.once('error', reject);
    w.once('exit', code => { if (code) reject(new Error(`an occlusion worker stopped with code ${code}`)); });
  }));
  const counts = await Promise.all(runs);
  out.set(new Float64Array(res));
  return { out, rays: counts.reduce((a, b) => a + b, 0) };
}

// the columns and rows of a height field's cells that fieldTriangles makes its points of (every `step` cells, within a box)
export function fieldGrid(f, step, box) {
  const [nx, nz] = f.dims;
  const i0 = Math.max(0, Math.floor((box[0] - f.origin[0]) / f.dx)), i1 = Math.min(nx - 1, Math.ceil((box[3] - f.origin[0]) / f.dx));
  const k0 = Math.max(0, Math.floor((box[2] - f.origin[2]) / f.dx)), k1 = Math.min(nz - 1, Math.ceil((box[5] - f.origin[2]) / f.dx));
  const cols = [], rows = [];
  for (let i = i0; i <= i1; i += step) cols.push(i); if (cols[cols.length - 1] !== i1) cols.push(i1);
  for (let k = k0; k <= k1; k += step) rows.push(k); if (rows[rows.length - 1] !== k1) rows.push(k1);
  return { cols, rows };
}
// a height field as triangles (every `step` cells, within a box), for rays
export function fieldTriangles(f, step, box) {
  const [nx] = f.dims, h = f.layer('height'), pts = [], idx = [];
  const { cols, rows } = fieldGrid(f, step, box);
  for (const k of rows) for (const i of cols) pts.push(f.origin[0] + (i + 0.5) * f.dx, h[k * nx + i], f.origin[2] + (k + 0.5) * f.dx);
  const W = cols.length;
  for (let r = 0; r + 1 < rows.length; r++) for (let c = 0; c + 1 < W; c++) { const a = r * W + c; idx.push([a, a + W, a + 1], [a + 1, a + W, a + W + 1]); }
  return { P: Float32Array.from(pts), tris: idx };
}
// a geometry made of triangles only, from positions and index triples
export function triGeo(P, tris) {
  const g = Geometry.fromPositions(P instanceof Float32Array ? P : Float32Array.from(P)), n = tris.length;
  const start = new Uint32Array(n + 1), verts = new Uint32Array(n * 3);
  for (let k = 0; k < n; k++) { start[k + 1] = (k + 1) * 3; verts.set(tris[k], k * 3); }
  g.setTopology(start, verts, new Uint8Array(n).fill(1));
  return g;
}
const heightFieldOf = (g, name) => { for (const [k, f] of g.fields) if (f.kind === 'height' && f.layers.has('height') && (!name || k === name)) return [k, f]; return null; };
// the triangles triangulate() makes of a geometry's closed polygons (meshTree's), counted without making them
const meshTriangles = g => { let n = 0; for (let p = 0; p < g.primCount; p++) if (g.primClosed[p]) n += Math.max(0, g.primStart[p + 1] - g.primStart[p] - 2); return n; };
// What a ray tree over nt triangles holds once built (geo/bvh.js buildBVH): its triangles reordered (nine numbers each),
// their order, and its nodes' bounds and links (at most two nodes a triangle: six and two numbers each); and what is made
// and dropped as it is built: the triangles it is built from (and the polygons' triangle lists, or a height field's points
// and corners in plain arrays and its triangles' topology), their centres and boxes, and the nodes' arrays before they are
// cut to size. In values, array by array.
const treeKept = nt => [[9 * nt, 'triangles'], [nt, 'order'], [12 * nt + 6, 'bounds'], [4 * nt + 2, 'links']];
const treeBuilding = (nt, verts) => [[9 * nt, 'triangles it is built from'], [3 * nt, "triangles' centres"], [6 * nt, "triangles' boxes"], [12 * nt + 12, "nodes' bounds"], [4 * nt + 4, "nodes' links"],
  ...(verts === undefined ? [[4 * nt, 'polygons as triangles']] : [[9 * verts, "height field's points"], [20 * nt, "height field's corners (plain arrays)"], [4.25 * nt + 1, "height field's topology"], [4 * nt, 'its triangles']])];

const occlusion = {
  name: 'occlusion', version: 1, category: 'fields',
  summary: "How much of the sky each point or ground cell sees (ambient occlusion): rays over the hemisphere round the normal, cosine-weighted, against the scene's meshes and height fields. Writes the share of sky seen (0..1) as a point attribute or a field layer: for darkening creases and the ground under stones and trees, and for snow and moss to know what is open.",
  inputs: { min: 1, max: 16, doc: 'First: what to measure (points with normals N, or polygons: their points; or a height field: its cells). Then the occluders: meshes (their polygons) and height fields. The first input occludes itself unless self is false.' },
  settings: {
    rays: { type: 'int', default: 32, min: 1, max: 1024, doc: 'Rays per point or cell.' },
    distance: { type: 'number', default: 4, min: 1e-4, doc: 'How far a ray looks (m): things further away do not shade.' },
    soft: { type: 'bool', default: true, doc: 'A blocked ray shades less the further away it was blocked (1 - t / distance); false: every blocked ray counts fully.' },
    bias: { type: 'number', default: 0.005, min: 0, doc: 'Rays start this far out along the normal (m), off the surface they leave.' },
    self: { type: 'bool', default: true, doc: 'Whether the first input shades itself.' },
    opacity: { type: 'array', check: SH.shaped(SH.listOf(SH.num(0, 1), 256)), default: [], doc: "By input after the first (in order): how much of a ray that meets it is blocked (1 solid; 0.5 a leafy crown). Default 1 each." },
    attribute: { type: 'string', default: 'ao', doc: 'Name of the point attribute or field layer written.' },
    field: { type: 'string', default: '', doc: 'For a height field target: which field (default: its first height field).' },
    step: { type: 'int', default: 1, min: 1, max: 16, doc: 'For a height field target: measure every step-th cell and fill between them (bilinear).' },
    heightStep: { type: 'int', default: 2, min: 1, max: 32, doc: 'Height fields become triangles every heightStep cells for the rays.' },
    margin: { type: 'number', default: -1, doc: 'Height-field occluders are cut to the target\'s bounds grown by this much (m); -1: the distance.' },
    seed: { type: 'int', default: 1 },
  },
  reads: ['P', 'N? (else from the polygons)', 'height fields: height'], writes: ['point attribute or field layer (default ao, 0..1)', 'detail.occlusion'],
  example: "g.occlusion('stone_ao', [stones, ground], { rays: 64, distance: 1.5 })",
  pitfalls: [
    'Cost is points x rays x log(triangles): measure a big height field every second or fourth cell (step) and keep distance to what matters.',
    'Leaf cards and other thin things should be given as polygons with an opacity below 1, or the ground under a tree reads as under a roof.',
    'Points need outward normals: a mesh with no N gets point normals from its polygons (area-weighted).',
  ],
  async cook(ctx, inputs, s) {
    const [target, ...rest] = inputs;
    const hf = target.pointCount ? null : heightFieldOf(target, s.field);
    if (!target.pointCount && !hf) ctx.fail('missing_input', 'occlusion measures points or a height field: the first input has neither.');
    if (s.opacity.length && (s.opacity.length > rest.length || !s.opacity.every(v => Number.isFinite(v) && v >= 0 && v <= 1))) ctx.fail('setting_range', `opacity is one number in 0..1 per occluder input (${rest.length} given), got ${JSON.stringify(s.opacity)}.`);
    // where the target lies, for cutting height-field occluders down to size
    let box;
    if (hf) { const [, f] = hf, h = f.layer('height'); let lo = Infinity, hi = -Infinity; for (const v of h) { lo = Math.min(lo, v); hi = Math.max(hi, v); } box = [f.origin[0], lo, f.origin[2], f.origin[0] + f.dims[0] * f.dx, hi, f.origin[2] + f.dims[1] * f.dx]; }
    else { box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]; const P = target.P; for (let i = 0; i < P.length; i += 3) for (let c = 0; c < 3; c++) { box[c] = Math.min(box[c], P[i + c]); box[3 + c] = Math.max(box[3 + c], P[i + c]); } }
    const m = s.margin >= 0 ? s.margin : s.distance, grown = [box[0] - m, box[1] - m, box[2] - m, box[3] + m, box[4] + m, box[5] + m];
    // occluders, each its own tree so each may have its own opacity: planned before any is built (each input's closed
    // polygons, and its height fields cut to the target's bounds grown by the margin, every heightStep cells)
    const plan = [];
    const planGeo = (g, opacity, label) => {
      if (g.primCount) { const nt = meshTriangles(g); if (nt) plan.push({ g, nt, opacity, label }); }
      for (const [k, f] of g.fields) if (f.kind === 'height' && f.layers.has('height')) {
        const { cols, rows } = fieldGrid(f, s.heightStep, grown), nt = 2 * Math.max(0, cols.length - 1) * Math.max(0, rows.length - 1);
        if (nt) plan.push({ f, nt, verts: cols.length * rows.length, opacity, label: `${label}.${k}` });
      }
    };
    if (s.self) planGeo(target, 1, 'self');
    rest.forEach((g, i) => planGeo(g, s.opacity[i] ?? 1, `input ${i + 1}`));
    if (!plan.length) ctx.fail('missing_input', 'Nothing to block the rays: give occluders (or leave self on with polygons or a height field).');
    // what is measured: the target's points, or its height field's cells every step cells
    const grid = hf ? (() => { const [nx, nz] = hf[1].dims, cols = [], rows = []; for (let i = 0; i < nx; i += s.step) cols.push(i); if (cols[cols.length - 1] !== nx - 1) cols.push(nx - 1); for (let k = 0; k < nz; k += s.step) rows.push(k); if (rows[rows.length - 1] !== nz - 1) rows.push(nz - 1); return { cols, rows }; })() : null;
    const total = hf ? grid.cols.length * grid.rows.length : target.pointCount, built = plan.reduce((t, q) => t + q.nt, 0);
    // the work, before any tree is built: a ray from every point or cell in every direction against every occluder (its cost
    // much the same however many triangles the tree holds: some 100 to 250 ns with the threads it shares the job among),
    // and two for each triangle placed in a tree
    plannedWork(ctx.limits, 'occlusion', total * s.rays * plan.length + 2 * built, { where: 'occlusion', product: `ray casts (${total} ${hf ? 'cells' : 'points'} x ${s.rays} rays x ${plan.length} occluders, and two for each of their ${built} triangles placed in a tree)`, ask: 'Fewer rays, a larger step or heightStep, or fewer points or occluders' });
    // the result: the target with the share of sky seen, one number a point or a cell (in place of one of that name)
    {
      let held = hf ? hf[1].dims[0] * hf[1].dims[1] : target.pointCount;
      for (const t of [target.points, target.verts, target.prims]) for (const a of t.map.values()) if (hf || t !== target.points || a.name !== s.attribute) held += a.data.length;
      for (const [k, f] of target.fields) { if (!f.layers.size) held += f.count ?? 0; for (const [l, d] of f.layers) if (!(hf && k === hf[0] && l === s.attribute)) held += d.length; }
      plannedFits(ctx.limits, { values: held }, `occlusion (the input's ${held} values with the share of sky seen)`);
    }
    // what the node holds while it measures, before any of it is made: every tree as it is kept, and the largest one's
    // building once (the rest are made and dropped one at a time); the results and the shared copies (measureAll)
    const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'occlusion');
    for (const q of plan) for (const [v, what] of treeKept(q.nt)) mem.reserve(v, `${q.label}'s ray tree (${q.nt} triangles): its ${what}`);
    { const cost = q => treeBuilding(q.nt, q.verts).reduce((t, [v]) => t + v, 0), big = plan.reduce((a, q) => (cost(q) > cost(a) ? q : a)); for (const [v, what] of treeBuilding(big.nt, big.verts)) mem.reserve(v, `${big.label}'s ray tree as it is built (${big.nt} triangles): the ${what}`); }
    const occ = plan.map(q => {
      if (q.g) return { ...meshTree(q.g), opacity: q.opacity, label: q.label };
      const { P, tris } = fieldTriangles(q.f, s.heightStep, grown);
      return { ...meshTree(triGeo(P, tris)), opacity: q.opacity, label: q.label };
    });

    // the directions: a cosine-weighted spiral over the hemisphere round +z (turned onto each normal, and about it by a hash)
    const dirs = hemisphere(s.rays), o = { rays: s.rays, distance: s.distance, bias: s.bias, soft: s.soft, seed: s.seed };
    let rayCount = 0;

    const out = target.clone(), name = s.attribute;
    let sum = 0, lo = 1, hi = 0, count = 0;
    if (!hf) {
      const n = target.pointCount, P = target.P;
      let N = target.points.has('N') ? target.points.data('N') : null;
      if (!N) {                                                          // point normals from the polygons, area-weighted
        mem.reserve(4 * meshTriangles(target), 'the polygons as triangles (for their normals)');
        N = mem.alloc(Float32Array, n * 3, 'the points\' normals'); const { tri } = triangulate(target), vp = target.vertPoint;
        for (let t = 0; t < tri.length; t += 3) {
          const a = vp[tri[t]] * 3, b = vp[tri[t + 1]] * 3, c = vp[tri[t + 2]] * 3;
          const e1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], e2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
          const f = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
          for (const v of [a, b, c]) for (let q = 0; q < 3; q++) N[v + q] += f[q];
        }
        for (let i = 0; i < n; i++) if (!N[i * 3] && !N[i * 3 + 1] && !N[i * 3 + 2]) N[i * 3 + 1] = 1;
      }
      const ao = mem.alloc(Float32Array, n, 'the share of sky seen'), Q = mem.alloc(Float64Array, n * 7, 'the queries');
      for (let i = 0; i < n; i++) Q.set([P[i * 3], P[i * 3 + 1], P[i * 3 + 2], N[i * 3], N[i * 3 + 1], N[i * 3 + 2], i + 1], i * 7);
      const m = await measureAll(occ, dirs, o, Q, n, mem); rayCount = m.rays;
      for (let i = 0; i < n; i++) { ao[i] = m.out[i]; sum += ao[i]; lo = Math.min(lo, ao[i]); hi = Math.max(hi, ao[i]); }
      out.points.set(name, 'f32', 1, ao); count = n;
    } else {
      const [fname, f] = hf, [nx, nz] = f.dims, h = f.layer('height'), ao = mem.alloc(Float32Array, nx * nz, 'the share of sky seen');
      const H = (i, k) => h[Math.min(nz - 1, Math.max(0, k)) * nx + Math.min(nx - 1, Math.max(0, i))];
      const { cols, rows } = grid;
      const meas = mem.alloc(Float32Array, cols.length * rows.length, 'the measured cells'), Q = mem.alloc(Float64Array, meas.length * 7, 'the queries');
      rows.forEach((k, r) => cols.forEach((i, c) => {
        const gx = (H(i + 1, k) - H(i - 1, k)) / (2 * f.dx), gz = (H(i, k + 1) - H(i, k - 1)) / (2 * f.dx);
        Q.set([f.origin[0] + (i + 0.5) * f.dx, h[k * nx + i], f.origin[2] + (k + 0.5) * f.dx, -gx, 1, -gz, k * nx + i + 1], (r * cols.length + c) * 7);
      }));
      const m = await measureAll(occ, dirs, o, Q, meas.length, mem); rayCount = m.rays;
      for (let q = 0; q < meas.length; q++) { const v = m.out[q]; meas[q] = v; sum += v; lo = Math.min(lo, v); hi = Math.max(hi, v); count++; }
      // fill between the measured cells
      let r = 0;
      for (let k = 0; k < nz; k++) {
        while (r + 1 < rows.length - 1 && rows[r + 1] <= k) r++;
        const k0 = rows[r], k1 = rows[Math.min(r + 1, rows.length - 1)], w = k1 > k0 ? (k - k0) / (k1 - k0) : 0;
        let c = 0;
        for (let i = 0; i < nx; i++) {
          while (c + 1 < cols.length - 1 && cols[c + 1] <= i) c++;
          const i0 = cols[c], i1 = cols[Math.min(c + 1, cols.length - 1)], u = i1 > i0 ? (i - i0) / (i1 - i0) : 0, W = cols.length;
          const a = meas[r * W + c], b = meas[r * W + Math.min(c + 1, W - 1)], cc = meas[Math.min(r + 1, rows.length - 1) * W + c], d = meas[Math.min(r + 1, rows.length - 1) * W + Math.min(c + 1, W - 1)];
          ao[k * nx + i] = (a * (1 - u) + b * u) * (1 - w) + (cc * (1 - u) + d * u) * w;
        }
      }
      out.fields.get(fname).setLayer(name, ao);
    }
    out.detail.occlusion = { measured: count, rays: rayCount, mean: count ? sum / count : 0, min: lo, max: hi, occluders: occ.map(q => ({ input: q.label, triangles: q.triangles, opacity: q.opacity })) };
    return out;
  },
};

export default [occlusion];
