// weather: what years of rain leave on buildings. Rain caught on the things that stick out of a wall (sills, ledges, units,
// fascias, the parapet) gathers at a few points along their edges and runs down the wall below as rivulets, past the window
// openings, carrying dirt (and rust from metal) and leaving streaks that fade with the distance run; walls stay wettest low
// down, where the street splashes them, and in the paths the water takes; moss grows where they stay wet. Simulated per wall
// with particles on a grid in the wall's plane; the result is an atlas field (wet, dirt, rust, moss, and soot when a smoke
// result with a deposit layer is given) that every point of the building addresses through wuv2.
import { Field } from '../geo/geometry.js';
import { nodeMemory, plannedFits, plannedWork } from '../geo/limits.js';
import { fbm3 } from '../rand.js';
import { wallRivulets } from './weather-walls.js';

// Walls with more work than this (drips x drops x rows, roughly; DAEDALA_THREADS_MIN overrides it, for tests) go to worker
// threads (DAEDALA_THREADS; 1: none).
const MIN_WORK = () => (process.env.DAEDALA_THREADS_MIN !== undefined && Number.isFinite(Number(process.env.DAEDALA_THREADS_MIN)) ? Number(process.env.DAEDALA_THREADS_MIN) : 2e7);
async function rivulets(jobs, o) {
  const work = jobs.reduce((a, j) => a + j.edges.length * 2.5 * o.drops * j.nv, 0);
  let n = 1;
  if (work >= MIN_WORK() && jobs.length > 1) {
    const env = Number(process.env.DAEDALA_THREADS);
    if (Number.isInteger(env) && env >= 1) n = env;
    else { try { const os = await import('node:os'); n = Math.max(1, Math.min(8, (os.availableParallelism?.() ?? os.cpus().length) - 1)); } catch { n = 1; } }
  }
  let Worker = null;
  if (n > 1) { try { ({ Worker } = await import('node:worker_threads')); } catch { /* a page: no threads */ } }
  if (!Worker) return jobs.map(j => wallRivulets(j, o));
  // the biggest walls first, pulled one at a time from a shared counter
  const order = jobs.map((j, i) => i).sort((a, b) => jobs[b].edges.length * jobs[b].nv - jobs[a].edges.length * jobs[a].nv);
  // (the results' list, one a wall, reserved by the op; one worker a thread: the machine's threads, at most eight unless
  // DAEDALA_THREADS asks for more, nothing a setting sizes)
  const next = new SharedArrayBuffer(4), out = new Array(jobs.length), runs = [];
  for (let k = 0; k < Math.min(n, jobs.length); k++) runs.push(new Promise((resolve, reject) => {
    const w = new Worker(new URL('./weather-worker.js', import.meta.url), { workerData: { jobs, order, o, next } });
    w.on('message', m => { for (const r of m) out[r.i] = r; });
    w.once('error', reject);
    w.once('exit', code => (code ? reject(new Error(`a weather worker stopped with code ${code}`)) : resolve()));
  }));
  await Promise.all(runs);
  return out;
}

// The walls packed into one atlas (shelves, tallest first), from their sizes alone ([{ nu, nv }], each given its corner
// ax, ay in the atlas): { AW, AH, sizes }. Its width is about the square root of all the walls' texels with their borders,
// so a wall far taller than it is wide leaves the rest of its shelf empty.
function packAtlas(sizes) {
  const order = sizes.map((w, i) => i).sort((a, b) => sizes[b].nv - sizes[a].nv);
  const total = sizes.reduce((a, w) => a + (w.nu + 2) * (w.nv + 2), 0), AW = Math.max(64, Math.ceil(Math.sqrt(total) * 1.15 / 4) * 4);
  let x = 0, y = 0, row = 0;
  for (const i of order) { const w = sizes[i]; if (x + w.nu + 2 > AW) { x = 0; y += row; row = 0; } w.ax = x + 1; w.ay = y + 1; x += w.nu + 2; row = Math.max(row, w.nv + 2); }
  return { AW, AH: Math.ceil((y + row) / 4) * 4, sizes };
}

const UNIT = 11;   // facade's mat for units (rust comes off them)

const weather = {
  name: 'weather', version: 2, category: 'build',
  summary: 'What years of rain leave on buildings: water caught by sills, ledges, units and parapets runs down the walls as rivulets (around the window openings), carrying dirt and rust and leaving streaks; walls wettest low down and along the water paths, moss where they stay wet; soot from a smoke result. Particles per wall; an atlas field (wet, dirt, rust, moss, soot) addressed by each point\'s wuv2.',
  inputs: { min: 1, max: 2, doc: "A building mesh from facade (points with wall and mat, detail.facade.frames). Optional second input: a smoke result whose volume field has a 'deposit' layer: soot stamped onto the walls it touched." },
  settings: {
    res: { type: 'number', default: 0.08, min: 0.01, doc: 'Atlas texel size (m) on full-detail buildings.' },
    farRes: { type: 'number', default: 0.25, min: 0.01, doc: 'Atlas texel size (m) on lod 1 buildings.' },
    drops: { type: 'number', default: 40, min: 1, max: 10000, doc: 'Particles from each drip point (more: smoother streaks), at most 10,000.' },
    reach: { type: 'number', default: 2.2, min: 0.1, doc: 'Distance (m) a rivulet runs before it has laid down two thirds of its dirt.' },
    spacing: { type: 'vec2', default: [0.6, 1.8], min: 0.05, doc: 'Range of distances (m) between drip points along a long edge (ledges, parapets).' },
    seed: { type: 'number', default: 0 },
  },
  reads: ['P', 'N', 'mat', 'wall', 'detail.facade.frames', 'second input: fields (volume) layer deposit'],
  writes: ['points: wuv2 (atlas uv; -1 where a point is on no wall)', "fields: weather (kind 'atlas'; layers wet, dirt, rust, moss, soot)", 'detail.weather (counts, atlas size; byWall: mean wet and dirt, most rust and soot per wall)'],
  example: "g.weather('aged', blocks, { res: 0.08 })",
  pitfalls: ['The atlas holds every wall at its texel size: many tall buildings at a fine res make a big texture (detail.weather.texels).', 'Roofs have no atlas texels (wuv2 = -1).'],
  async cook(ctx, [src, smoke], s) {
    const frames = src.detail?.facade?.frames;
    if (!Array.isArray(frames) || !frames.length) ctx.fail('missing_detail', 'weather needs a mesh from facade (detail.facade.frames).', { hint: 'g.weather(name, g.facade(...))' });
    const P = src.P, N = src.points.data('N'), mat = src.points.data('mat'), wallOf = src.points.data('wall');
    // (every wall's grid and the rivulets' layers on it, held to the node's limits before the first is made: a wall's size
    // comes from the input, its texel from res; then the atlas they are packed into, which the shelves make larger than the
    // walls (a tall thin wall leaves a whole shelf as wide as the atlas), with its five layers and what the input brings)
    let pack;
    {
      let texels = 0;
      const sizes = [];
      for (const f of frames) { const res = f?.lod >= 1 ? s.farRes : s.res, nu = Math.max(1, Math.ceil(f?.L / res)), nv = Math.max(1, Math.ceil(f?.H / res)); texels += Number.isFinite(nu * nv) ? (nu + 2) * (nv + 2) : Infinity; sizes.push({ nu, nv }); }
      plannedFits(ctx.limits, { values: texels * 10 }, `weather (${texels} texels of walls)`);
      pack = packAtlas(sizes);
      let held = 2 * src.pointCount;
      for (const t of [src.points, src.verts, src.prims]) for (const a of t.map.values()) if (t !== src.points || a.name !== 'wuv2') held += a.data.length;
      plannedFits(ctx.limits, { values: held + 5 * pack.AW * pack.AH }, `weather (an atlas of ${pack.AW} x ${pack.AH} texels, five layers)`);
    }
    // each wall's grid (its openings' flags made once the work is counted)
    const walls = frames.map((f, id) => {
      const res = f.lod >= 1 ? s.farRes : s.res, nu = Math.max(1, Math.ceil(f.L / res)), nv = Math.max(1, Math.ceil(f.H / res));
      return { ...f, id, res, nu, nv, hole: null, wet: null, dirt: null, rust: null, edges: [] };
    });
    // (the openings' texel ranges and the catching edges found, at most one a face: in plain arrays, counted first)
    const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'weather');
    mem.reserve(24 * src.primCount, "the openings and catching edges (plain arrays, at most one a face)");
    const toWall = (w, i) => { const x = P[i * 3] - w.o[0], y = P[i * 3 + 1] - w.o[1], z = P[i * 3 + 2] - w.o[2]; return [x * w.T[0] + z * w.T[2], y, x * w.N[0] + z * w.N[2]]; };
    // what each face is to its wall: an opening (recessed, facing out) or a catching edge (a top that sticks out); the
    // openings' texels are marked once they and the rivulets are counted
    const openings = [];
    let opened = 0;
    for (let p = 0; p < src.primCount; p++) {
      const a = src.primStart[p], b = src.primStart[p + 1], i0 = src.vertPoint[a], id = wallOf[i0];
      if (id < 0 || id >= walls.length) continue;
      const w = walls[id], n = [N[i0 * 3], N[i0 * 3 + 1], N[i0 * 3 + 2]];
      const c = []; for (let k = a; k < b; k++) c.push(toWall(w, src.vertPoint[k]));
      const umin = Math.min(...c.map(q => q[0])), umax = Math.max(...c.map(q => q[0])), vmin = Math.min(...c.map(q => q[1])), vmax = Math.max(...c.map(q => q[1]));
      const wmin = Math.min(...c.map(q => q[2])), wmax = Math.max(...c.map(q => q[2]));
      const facing = n[0] * w.N[0] + n[2] * w.N[2];
      if (facing > 0.9 && wmin < -0.02) {
        const v0 = Math.max(0, Math.floor(vmin / w.res)), v1 = Math.min(w.nv, Math.ceil(vmax / w.res)), u0 = Math.max(0, Math.floor(umin / w.res)), u1 = Math.min(w.nu, Math.ceil(umax / w.res));
        if (v1 > v0 && u1 > u0) { openings.push(w, v0, v1, u0, u1); opened += (v1 - v0) * (u1 - u0); }
      } else if (n[1] > 0.9 && umax - umin > 0.05) {
        const sticksOut = wmax > 0.02, catchW = sticksOut ? wmax - Math.max(0, wmin) : 0.25;
        w.edges.push({ u0: umin, u1: umax, v: vmin, catch: catchW, rust: mat[i0] === UNIT, short: umax - umin < 2.5 });
      }
    }
    // the work, before any of it is done: the openings' texels, and the most steps the rivulets can take: from every drip
    // point an edge can have (a short edge three, a long one one every shortest spacing), the most particles (drops x 1.4),
    // each running down at most every row from its edge to the foot of the wall
    {
      const most = Math.max(1, Math.round(s.drops * 1.4)), least = Math.min(s.spacing[0], s.spacing[1]);
      let steps = 0;
      for (const w of walls) for (const e of w.edges) steps += (e.short ? 3 : Math.floor((e.u1 - e.u0) / least) + 1) * most * (e.v > 0 ? Math.ceil(e.v / w.res) : 0);
      plannedWork(ctx.limits, 'weather', opened + steps, { where: 'weather', product: `rivulet steps (${opened} texels of openings, and at most ${steps} steps of drops down the walls below ${walls.reduce((t, w) => t + w.edges.length, 0)} catching edges at ${most} drops a drip point)`, ask: 'Fewer drops, a wider spacing, or a coarser res' });
    }
    // what the walls hold while the rivulets run, before any of it is made: the openings' flags (a byte a texel), the wet,
    // dirt and rust each wall's rivulets lay down (weather-walls.js: three numbers a texel), and the copies of the walls'
    // openings and edges each worker thread is sent (at most eight, whether or not they run: whether a node fits never
    // depends on the machine)
    let texels = 0, edges = 0; for (const w of walls) { texels += w.nu * w.nv; edges += w.edges.length; }
    for (const w of walls) w.hole = mem.alloc(Uint8Array, w.nu * w.nv, `wall ${w.id}'s openings (${w.nu} x ${w.nv} texels)`);
    mem.reserve(3 * texels, "the rivulets' wet, dirt and rust (three numbers a texel of every wall)");
    mem.reserve(8 * (texels / 4 + 16 * edges + 8 * walls.length), "the walls' openings and edges sent to each worker thread (eight at most)");
    mem.reserve(2 * walls.length + 1, "the rivulets' results (a list, one a wall) and the job counter");
    for (let q = 0; q < openings.length; q += 5) {
      const w = openings[q], [v0, v1, u0, u1] = openings.slice(q + 1, q + 5);
      for (let iv = v0; iv < v1; iv++) for (let iu = u0; iu < u1; iu++) w.hole[iv * w.nu + iu] = 1;
    }
    // the rivulets, wall by wall: each wall has its own random stream, so walls can run on worker threads and come out the
    // same whichever thread runs them
    const base = Math.floor(s.seed * 7919) + 13;
    const jobs = walls.map(w => ({ nu: w.nu, nv: w.nv, res: w.res, hole: w.hole, edges: w.edges, seed: (base + Math.imul(w.id + 1, 0x9e3779b1)) >>> 0 }));
    const o = { drops: s.drops, reach: s.reach, spacing: s.spacing };
    const done = await rivulets(jobs, o);
    let particles = 0;
    walls.forEach((w, i) => { w.wet = done[i].wet; w.dirt = done[i].dirt; w.rust = done[i].rust; particles += done[i].particles; });
    // the walls in the atlas, where the plan packed them
    const { AW, AH } = pack;
    walls.forEach((w, i) => { w.ax = pack.sizes[i].ax; w.ay = pack.sizes[i].ay; });
    const field = new Field({ kind: 'atlas', dims: [AW, AH], dx: s.res });
    const L = Object.fromEntries(['wet', 'dirt', 'rust', 'moss', 'soot'].map(n => [n, field.addLayer(n)]));
    // the deposit of a smoke result, sampled where each texel's wall stands
    const vol = smoke ? [...smoke.fields.values()].find(f => f.kind === 'volume' && f.layers.has('deposit')) : null;
    if (smoke && !vol) ctx.fail('missing_layer', "The second input has no volume field with a 'deposit' layer.", { hint: "Run smoke with deposit: true." });
    const depAt = vol ? (() => { const d = vol.layer('deposit'), [nx, ny, nz] = vol.dims; return (px, py, pz) => { const i = Math.floor((px - vol.origin[0]) / vol.dx), j = Math.floor((py - vol.origin[1]) / vol.dx), kk = Math.floor((pz - vol.origin[2]) / vol.dx); return i < 0 || j < 0 || kk < 0 || i >= nx || j >= ny || kk >= nz ? 0 : d[(kk * ny + j) * nx + i]; }; })() : null;
    let maxDep = 0;
    // (each wall's texels with water on them, sorted for its scale: a plain list and its copy, the largest wall's once)
    mem.reserve(3 * walls.reduce((m, w) => Math.max(m, w.nu * w.nv), 0), "a wall's wet texels sorted (the largest wall's)");
    for (const w of walls) {
      // a scale per wall from its own drips, so the busiest paths come out near 1
      const p98 = a => { const nz = Float32Array.from(a.filter(x => x > 0)).sort(); return nz.length ? nz[Math.floor(nz.length * 0.98)] : 1; };
      const sWet = p98(w.wet), sDirt = p98(w.dirt), sRust = p98(w.rust);
      for (let iv = 0; iv < w.nv; iv++) for (let iu = 0; iu < w.nu; iu++) {
        const c = iv * w.nu + iu, t = (w.ay + iv) * AW + (w.ax + iu), v = (iv + 0.5) * w.res, u = (iu + 0.5) * w.res;
        const splash = Math.exp(-v / 0.45);   // the street splashes the bottom of the wall
        const wet = Math.min(1, w.wet[c] / sWet * 0.8 + splash * 0.7);
        L.wet[t] = wet; L.dirt[t] = Math.min(1, w.dirt[c] / sDirt * 0.85 + splash * 0.35); L.rust[t] = Math.min(1, w.rust[c] / sRust * 0.85);
        const wx = w.o[0] + w.T[0] * u, wz = w.o[2] + w.T[2] * u, patch = fbm3(wx * 0.9, v * 0.9, wz * 0.9, { seed: 5 }) * 0.5 + 0.5;
        L.moss[t] = Math.max(0, Math.min(1, (wet - 0.45) * 2.2)) * (v < 2.5 ? 1 : 0.35) * patch;
        if (depAt) { const d = depAt(wx + w.N[0] * 0.2, w.o[1] + v, wz + w.N[2] * 0.2); L.soot[t] = d; maxDep = Math.max(maxDep, d); }
      }
    }
    if (maxDep > 0) for (let t = 0; t < L.soot.length; t++) L.soot[t] = Math.min(1, L.soot[t] / (maxDep * 0.5));
    // per wall: mean wet and dirt, the most rust and soot (for checks)
    const byWall = walls.map(w => { let wet = 0, dirt = 0, rust = 0, soot = 0; for (let iv = 0; iv < w.nv; iv++) for (let iu = 0; iu < w.nu; iu++) { const t = (w.ay + iv) * AW + (w.ax + iu); wet += L.wet[t]; dirt += L.dirt[t]; rust = Math.max(rust, L.rust[t]); soot = Math.max(soot, L.soot[t]); } const n = w.nu * w.nv; return { wet: wet / n, dirt: dirt / n, rust, soot }; });
    // every point's place in the atlas: its position projected onto its wall
    const out = src.clone(), wuv2 = mem.alloc(Float32Array, src.pointCount * 2, "the points' places in the atlas").fill(-1);
    for (let i = 0; i < src.pointCount; i++) {
      const id = wallOf[i]; if (id < 0 || id >= walls.length) continue;
      const w = walls[id], [u, v] = toWall(w, i);
      wuv2[i * 2] = (w.ax + Math.min(Math.max(u / w.res, 0), w.nu)) / AW; wuv2[i * 2 + 1] = (w.ay + Math.min(Math.max(v / w.res, 0), w.nv)) / AH;
    }
    out.points.set('wuv2', 'f32', 2, wuv2);
    out.fields.set('weather', field);
    out.detail.weather = { walls: walls.length, particles, texels: AW * AH, atlas: [AW, AH], soot: !!depAt, byWall };
    return out;
  },
};

export default [weather];
