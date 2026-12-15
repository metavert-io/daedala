// boids: flocks and schools on the GPU (src/solvers/boids.js): fish, birds, anything that steers by its neighbours, toward
// goals and round vortices, away from predators and off solid shapes.
import { Geometry } from '../geo/geometry.js';
import { fail } from '../errors.js';
import { trapGpuErrors } from '../host/gpu.js';
import { SPECIES } from '../solvers/boids-species.js';
import { nodeMemory, plannedFits, plannedWork, workCounter } from '../geo/limits.js';

/** A column's empty levels: the agents' places along its axis (al, sorted) between lo and hi (its 5th and 95th
 *  percentiles) counted in 1 m slices, and the slices holding under a fifth of the mean. The slices are as many as the
 *  column is metres tall, so they are held to the node's limits (a flock spread over a great height) before they are made,
 *  and counted with the op's work (checks: a workCounter, eight slices a check) before they are walked. */
export function columnGaps(al, lo, hi, limits, checks = null) {
  const nb = Math.max(1, Math.round(hi - lo));
  plannedFits(limits, { values: nb }, `boids (a column ${nb} m tall, in 1 m slices)`);
  checks?.add(nb / 8);
  // (one column's at a time: each held to the node's limits as it is made, on an account of its own)
  const bins = nodeMemory(limits, 'boids').alloc(Uint32Array, nb, `a column's slices (${nb} m)`);
  for (const a of al) if (a >= lo && a <= hi) bins[Math.min(nb - 1, Math.floor((a - lo) / (hi - lo || 1) * nb))]++;
  const meanBin = bins.reduce((t, b) => t + b, 0) / nb;
  return bins.filter(b => b < meanBin * 0.2).length;
}

// What the boids solver allocates for n agents of S species with NP predators' slots, buffer by buffer, in values
// (src/solvers/boids.js createBoids with the buckets it picks, readback): its species, made on the CPU; the positions and
// velocities (vec4s, from the starting ones it makes), the next velocities and the extra state (vec4s), the buckets' counts
// and starts (a power of two, at least twice the agents and 16,384), the blocks' sums, and per agent its bucket, its rank and
// the sorted order: each on the GPU and in the array three.js keeps of it. The species' parameters (12 vec4s each) and the
// predators' places and velocities (a vec4 each), in uniform arrays: each vec4 a three.js Vector4 in a plain array (some
// 128 bytes in all: 32 values), the uniforms' array and its buffer on the GPU (4 each). Read back: positions, velocities and
// extra state, and the copies sliced from them.
function boidsBuffers(n, S = 1, NP = 1) {
  const H = Math.max(16384, 2 ** Math.ceil(Math.log2(n * 2)));
  const both = (v, what) => [[v, `${what} on the GPU`], [v, `${what} (the array three.js keeps of it)`]];
  const vec4s = (k, what) => [[32 * k, `${what} (three.js Vector4s)`], [4 * k, `${what} (the uniforms' array)`], [4 * k, `${what} (the uniforms on the GPU)`]];
  return [
    [n, "agents' species"], ...both(4 * n, 'positions'), ...both(4 * n, 'velocities'), ...both(4 * n, 'next velocities'), ...both(4 * n, 'extra state'),
    ...both(H, "buckets' counts"), ...both(H, "buckets' starts"), ...both(Math.ceil(H / 256), "blocks' sums"), ...both(n, "agents' buckets"), ...both(n, "agents' ranks"), ...both(n, 'sorted agents'),
    ...vec4s(12 * S, `${S} species' parameters`), ...vec4s(2 * NP, `${NP} predators' places and velocities`),
    [4 * n, 'positions read back'], [4 * n, "positions' copy"], [4 * n, 'velocities read back'], [4 * n, "velocities' copy"], [4 * n, 'extra state read back'], [4 * n, "extra state's copy"],
  ];
}

// The work a boids run does on the GPU (geo/limits.js WORK_LIMITS.boids), in agent steps: every agent, every substep of every
// frame, each a step's sort and steer as costly as when agents crowd into one cell (they read up to 1,024 neighbours a cell
// and queue on one count), a few agents counted as BOIDS_FLOOR (what a substep's eight passes cost however few there are);
// and each substep, every species' and predator's uniforms set, and every agent's look at every predator (16,384 of those an
// agent step). { units, product }
const BOIDS_FLOOR = 256;
export function boidsWork(agents, species, predators, steps, substeps) {
  const slots = Math.max(1, predators), per = Math.max(agents, BOIDS_FLOOR) + species + slots * (1 + agents / 16384);
  return { units: steps * substeps * per, product: `agent steps (${steps} frames x ${substeps} substeps x (${agents} agents${agents < BOIDS_FLOOR ? `, counted as ${BOIDS_FLOOR},` : ''} + ${species} species + ${slots} predator slots x (1 + ${agents} agents / 16384)))` };
}
// The work after the run, on the CPU (WORK_LIMITS.boidsStats), in checks: for each agent its nearest neighbour, one check
// for every agent in the 27 cells round it, and a milling species' column in 1 m slices (eight a check) (both counted as
// they come: they depend on where the agents ended), and 512 for looking up those cells and its species' stats; every
// species' look through the agents (32 agents a check), and every agent's distance to every predator (four checks each).
// { units, product }: what is known before the run
export function boidsStatsWork(agents, species, predators) {
  return { units: agents * 512 + Math.ceil(species * agents / 32) + 4 * agents * predators, product: `checks (${agents} agents x 512 + ${species} species x ${agents} agents / 32 + 4 x ${agents} agents x ${predators} predators, and a check for every neighbour each agent is measured against)` };
}

const VEC3 = ['goal', 'vortex', 'vortexAxis', 'vortexLean'];
const checkSpecies = (v, key, op, node) => {
  if (!v.length) fail('setting_range', 'boids needs at least one species.', { node, op: op.name });
  return v.map((sp, k) => {
    const bad = m => fail('setting_type', `${op.name} species ${k} (node '${node}'): ${m}`, { node, op: op.name, hint: `Keys: name, ${Object.keys(SPECIES).join(', ')}.` });
    if (!sp || typeof sp !== 'object' || Array.isArray(sp)) bad('each species is an object.');
    for (const [name, val] of Object.entries(sp)) {
      if (name === 'name') { if (typeof val !== 'string') bad('name is a string.'); continue; }
      if (!(name in SPECIES)) bad(`unknown key '${name}'.`);
      if (VEC3.includes(name)) { if (!Array.isArray(val) || val.length !== 3 || !val.every(Number.isFinite)) bad(`${name} must be [x, y, z].`); }
      else if (typeof val !== 'number' || !Number.isFinite(val)) bad(`${name} must be a number.`);
    }
    const s = { ...SPECIES, ...sp };
    if (!(s.maxSpeed > 0) || s.minSpeed < 0 || s.minSpeed > s.maxSpeed) bad('speeds need 0 <= minSpeed <= maxSpeed, maxSpeed > 0.');
    if (!(s.radius > 0) || s.separation < 0) bad('radius must be > 0 and separation >= 0.');
    return structuredClone(sp);
  });
};

const boids = {
  name: 'boids', version: 1, category: 'simulate',
  summary: "Flocks and schools on the GPU (Reynolds' boids for tens of thousands): each agent keeps apart from its neighbours, matches its own kind's heading and closes on them; per species a goal, a vortex to mill round (a tornado of jacks), predators to flee, a margin it keeps off solids (an sdf volume) looking ahead, a ceiling and floor, the current carrying it, speeds and a tail-beat phase. Outputs the agents (v, species, phase, turn) with order, spacing and clearance stats.",
  inputs: { min: 1, max: 2, doc: 'Starting points (attributes used if present: species (int index into species), v (vec3)), then an optional solid: a volume field from sdf (its sdf layer).' },
  settings: {
    species: { type: 'array', default: [{}], check: checkSpecies, doc: `Per species: { name, ${Object.entries(SPECIES).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(', ')} }. Speeds m/s, forces m/s^2, distances m.` },
    seconds: { type: 'number', max: 3600, default: 5, min: 0 },
    fps: { type: 'int', default: 60, min: 1, max: 1000 },
    substeps: { type: 'int', default: 1, min: 1, max: 32 },
    flow: { type: 'vec3', default: [0, 0, 0], doc: "The current (m/s); each species is carried by its drift share of it." },
    predators: { type: 'array', default: [], doc: '[{ at: [x, y, z], radius, velocity: [x, y, z] }]: predators moving in straight lines that agents flee (within the larger of radius and their fleeRadius).', check: (v, key, op, node) => v.map(p => {
      if (!p || !Array.isArray(p.at) || p.at.length !== 3 || !p.at.every(Number.isFinite)) fail('setting_type', `each predator needs at: [x, y, z], got ${JSON.stringify(p)}.`, { node, op: op.name });
      return { at: p.at.slice(), radius: p.radius ?? 6, velocity: Array.isArray(p.velocity) ? p.velocity.slice() : [0, 0, 0] };
    }) },
    cell: { type: 'number', default: 0, min: 0, doc: "The neighbour hash's cell (m); 0: the largest species radius." },
    seed: { type: 'int', default: 0 },
  },
  reads: ['P', 'species?', 'v?', 'volume field sdf (second input)'], writes: ['points: P, v, species, phase, turn, speed, panic', 'detail.boids'],
  example: "g.boids('school', spawn, { species: [{ maxSpeed: 1.2, cruise: 0.8, radius: 1.5, separation: 0.35 }], seconds: 10 })",
  pitfalls: [
    'Neighbourhoods come from a hash of cells as large as the widest radius: keep radii near each other across species, or set cell.',
    "A species' goal pulls from anywhere: give goalRadius so a school roams round it rather than piling onto the point.",
    'Agents never end inside the sdf (they are pushed out each step); keep spawn points outside it.',
  ],
  cook: async (ctx, [src, solid], s) => {
    const n = src.pointCount; if (!n) ctx.fail('nothing_to_simulate', 'No starting points.');
    const sp = src.points.has('species') ? src.points.data('species') : null, vA = src.points.has('v') ? src.points.data('v') : null;
    const S = s.species.length;
    // the work: the run on the GPU, and what is known of the stats after it (boidsWork, boidsStatsWork), before anything is
    // made or the GPU is asked for; the stats' checks are counted on as the neighbours are measured
    const steps = Math.round(s.seconds * s.fps), work = boidsWork(n, S, s.predators.length, steps, s.substeps), after = boidsStatsWork(n, S, s.predators.length);
    plannedWork(ctx.limits, 'boids', work.units, { where: 'boids', product: work.product, ask: 'Fewer seconds or frames per second, fewer substeps, or fewer agents' });
    plannedWork(ctx.limits, 'boidsStats', after.units, { where: 'boids (its stats after the run)', product: after.product, ask: 'Fewer agents, species or predators' });
    const checks = workCounter(ctx.limits, 'boidsStats', { where: 'boids (its stats after the run)', product: "checks (the nearest neighbours, every agent against those in the cells round it, and the columns' slices)", ask: 'Fewer agents, or agents spread wider than one neighbour cell' });
    checks.add(after.units);
    // what the node comes out with (the agents, eleven numbers each) and what it holds while it cooks (the solver's buffers on
    // the GPU and read back, the agents' arrays here, the neighbour grid), before any is made or the GPU is asked for
    plannedFits(ctx.limits, { points: n, values: 11 * n }, `boids (${n} agents)`);
    for (const [v, what] of boidsBuffers(n, S, Math.max(1, s.predators.length))) ctx.reserve(v, `the boids solver's ${what} (${n} agents)`);
    // (the neighbour grid: a key and a list for each occupied cell, at most one cell an agent: four plain elements an agent)
    ctx.reserve(8 * n, `the boids' neighbour grid (${n} agents)`);
    // (and each species' stats: its agents and their places along its axis, plain arrays of at most every agent)
    ctx.reserve(4 * n, `a species' agents for its stats (${n} agents)`);
    const kind = ctx.alloc(Float32Array, n, "the agents' species"); for (let i = 0; i < n; i++) { kind[i] = sp ? Math.round(sp[i]) : 0; if (kind[i] < 0 || kind[i] >= S) ctx.fail('setting_range', `Point ${i} has species ${kind[i]}; there ${S === 1 ? 'is one species' : `are ${S} species`}.`); }
    let field = null, cpuSdf = null;
    if (solid) {
      field = [...solid.fields.values()].find(f => f.kind === 'volume' && f.layers.has('sdf'));
      if (!field) fail('missing_layer', 'The solid input has no volume field with an sdf layer.', { hint: 'Make one with g.sdf(...).' });
      const { createSdf } = await import('../solvers/sdf.js');
      cpuSdf = createSdf({ data: field.layer('sdf'), dims: field.dims, origin: field.origin, dx: field.dx });
      ctx.reserve(field.layer('sdf').length, "the solid's distances on the GPU");
    }
    const gpu = await ctx.gpu();
    const { createBoids } = await import('../solvers/boids.js'), T = await import('three/tsl');
    const copy = (a, what) => { const c = ctx.alloc(Float32Array, a.length, what); c.set(a); return c; };
    const sim = createBoids(gpu.renderer, { count: n, species: s.species, speciesOf: kind, positions: copy(src.P, "the agents' starting positions"), velocities: vA ? copy(vA, "the agents' starting velocities") : null, sdf: cpuSdf ? cpuSdf.tsl : null,
      flow: () => T.vec3(...s.flow), predators: Math.max(1, s.predators.length), cell: s.cell || undefined, seed: s.seed });
    const dt = 1 / (s.fps * s.substeps);
    let out;
    await trapGpuErrors(gpu, 'the boids solver', async () => {
      for (let k = 0; k < steps; k++) {
        for (let j = 0; j < s.substeps; j++) {
          const t = (k * s.substeps + j) * dt;
          s.predators.forEach((p, q) => sim.setPredator(q, p.at.map((a, c) => a + p.velocity[c] * t), p.radius, p.velocity));
          sim.step(dt);
        }
        if (k % 30 === 29) await gpu.device.queue.onSubmittedWorkDone();
      }
      out = await sim.readback();
    });
    const A = (Type, k, what) => ctx.alloc(Type, k, `the agents' ${what}`);
    const P = A(Float32Array, n * 3, 'positions'), V = A(Float32Array, n * 3, 'velocities'), phase = A(Float32Array, n, 'phases'), turn = A(Float32Array, n, 'turns'), speed = A(Float32Array, n, 'speeds'), panic = A(Float32Array, n, 'panic'), spec = A(Int32Array, n, 'species');
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < 3; c++) { P[i * 3 + c] = out.pos[i * 4 + c]; V[i * 3 + c] = out.vel[i * 4 + c]; }
      spec[i] = Math.round(out.pos[i * 4 + 3]); phase[i] = out.vel[i * 4 + 3]; turn[i] = out.aux[i * 4]; speed[i] = out.aux[i * 4 + 1]; panic[i] = out.aux[i * 4 + 2];
      for (let c = 0; c < 3; c++) if (!Number.isFinite(P[i * 3 + c]) || !Number.isFinite(V[i * 3 + c])) ctx.fail('sim_diverged', `Agent ${i} became ${P[i * 3 + c]} / ${V[i * 3 + c]}.`, { hint: 'Lower maxForce or use substeps.' });
    }
    const g = Geometry.fromPositions(P);
    g.points.set('v', 'f32', 3, V); g.points.set('species', 'i32', 1, spec); g.points.set('phase', 'f32', 1, phase); g.points.set('turn', 'f32', 1, turn); g.points.set('speed', 'f32', 1, speed); g.points.set('panic', 'f32', 1, panic);
    // nearest neighbours (any kind), by a grid
    const nn = ctx.alloc(Float32Array, n, "the agents' nearest neighbours").fill(Infinity), h = Math.max(...s.species.map(q => q.radius ?? SPECIES.radius)), grid = new Map(), key = (a, b, c) => `${a},${b},${c}`;
    for (let i = 0; i < n; i++) { const k = key(Math.floor(P[i * 3] / h), Math.floor(P[i * 3 + 1] / h), Math.floor(P[i * 3 + 2] / h)); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i); }
    for (let i = 0; i < n; i++) {
      const a = Math.floor(P[i * 3] / h), b = Math.floor(P[i * 3 + 1] / h), c = Math.floor(P[i * 3 + 2] / h);
      for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
        const near = grid.get(key(a + x, b + y, c + z)) ?? [];
        checks.add(near.length);
        for (const j of near) if (j !== i) nn[i] = Math.min(nn[i], Math.hypot(P[i * 3] - P[j * 3], P[i * 3 + 1] - P[j * 3 + 1], P[i * 3 + 2] - P[j * 3 + 2]));
      }
    }
    const tEnd = steps * s.substeps * dt;
    const per = s.species.map((q, k) => {
      const Q = { ...SPECIES, ...q }, ids = []; for (let i = 0; i < n; i++) if (spec[i] === k) ids.push(i);
      const m = ids.length || 1, dir = [0, 0, 0], cen = [0, 0, 0];
      let sMin = Infinity, sMax = 0, sSum = 0, nnMin = Infinity, nnSum = 0, nnCount = 0;
      for (const i of ids) {
        const L = Math.hypot(V[i * 3], V[i * 3 + 1], V[i * 3 + 2]) || 1;
        for (let c = 0; c < 3; c++) { dir[c] += V[i * 3 + c] / L; cen[c] += P[i * 3 + c] / m; }
        sMin = Math.min(sMin, L); sMax = Math.max(sMax, L); sSum += L;
        if (Number.isFinite(nn[i])) { nnMin = Math.min(nnMin, nn[i]); nnSum += nn[i]; nnCount++; }
      }
      const r = x => +x.toPrecision(6);
      const o = { name: Q.name ?? `species${k}`, count: ids.length, polarization: r(Math.hypot(...dir) / m), meanSpeed: r(sSum / m), minSpeed: r(sMin), maxSpeed: r(sMax), centroid: cen.map(r), nearest: { min: r(nnMin), mean: r(nnCount ? nnSum / nnCount : Infinity) } };
      if (Q.vortexWeight > 0) {
        const ax = Q.vortexAxis.map(a => a / (Math.hypot(...Q.vortexAxis) || 1)); let rad = 0, spin = 0;
        for (const i of ids) {
          const d = [0, 1, 2].map(c => P[i * 3 + c] - Q.vortex[c]), al = d[0] * ax[0] + d[1] * ax[1] + d[2] * ax[2], rp = d.map((v, c) => v - ax[c] * al), rl = Math.hypot(...rp) || 1;
          const tg = [ax[1] * rp[2] - ax[2] * rp[1], ax[2] * rp[0] - ax[0] * rp[2], ax[0] * rp[1] - ax[1] * rp[0]].map(v => v / rl);
          rad += rl / m; spin += (V[i * 3] * tg[0] + V[i * 3 + 1] * tg[1] + V[i * 3 + 2] * tg[2]) / m;
        }
        // the column's shape: its height (5th to 95th percentile along the axis), its width (twice the mean distance from
        // the axis at each level), the empty levels in it (1 m slices holding under a fifth of the mean: a column broken
        // into balls has them), and how far its top quarter is carried off its bottom quarter (the lean)
        const al = ids.map(i => [0, 1, 2].reduce((t, c) => t + (P[i * 3 + c] - Q.vortex[c]) * ax[c], 0)).sort((a, b) => a - b);
        const lo = al[Math.floor(al.length * 0.05)] ?? 0, hi = al[Math.floor(al.length * 0.95)] ?? 0, gaps = columnGaps(al, lo, hi, ctx.limits, checks);
        const quarter = (from, to) => { const c = [0, 0, 0]; let n = 0; for (const i of ids) { const a = [0, 1, 2].reduce((t, k) => t + (P[i * 3 + k] - Q.vortex[k]) * ax[k], 0); if (a >= from && a <= to) { for (let k = 0; k < 3; k++) c[k] += P[i * 3 + k]; n++; } } return c.map(v => v / (n || 1)); };
        const span = hi - lo, bot = quarter(lo, lo + span / 4), top = quarter(hi - span / 4, hi), d = top.map((v, c) => v - bot[c]), dl = d[0] * ax[0] + d[1] * ax[1] + d[2] * ax[2];
        let wsum = 0; const cAt = a => { const t = Math.min(1, Math.max(0, (a - lo) / (span || 1))); return bot.map((v, c) => v + (top[c] - v) * t - ax[c] * 0); };
        for (const i of ids) { const a = [0, 1, 2].reduce((t, k) => t + (P[i * 3 + k] - Q.vortex[k]) * ax[k], 0), c = cAt(a), q = [0, 1, 2].map(k => P[i * 3 + k] - c[k]), qa = q[0] * ax[0] + q[1] * ax[1] + q[2] * ax[2]; wsum += Math.hypot(...q.map((v, k) => v - ax[k] * qa)) / m; }
        o.vortex = { meanRadius: r(rad), meanTangentialSpeed: r(spin), height: r(span), width: r(2 * wsum), gaps, lean: d.map((v, c) => r(v - ax[c] * dl)) };
      }
      if (s.predators.length) {
        let near = Infinity, mean = 0;
        for (const i of ids) { let d = Infinity; for (const p of s.predators) d = Math.min(d, Math.hypot(...[0, 1, 2].map(c => P[i * 3 + c] - (p.at[c] + p.velocity[c] * tEnd)))); near = Math.min(near, d); mean += d / m; }
        o.predator = { nearest: r(near), mean: r(mean) };
      }
      return o;
    });
    g.detail.boids = { agents: n, species: S, seconds: tEnd, perSpecies: per };
    if (cpuSdf) {
      let inside = 0, clear = Infinity;
      for (let i = 0; i < n; i++) { const d = cpuSdf.distanceAt(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); if (d < 0) inside++; clear = Math.min(clear, d); }
      g.detail.boids.insideSolid = inside; g.detail.boids.minClearance = +clear.toPrecision(6);
    }
    return g;
  },
};

export default [boids];
