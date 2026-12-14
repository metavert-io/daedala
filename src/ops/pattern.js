// pattern: Turing patterns by reaction and diffusion (src/solvers/pattern.js) on a repeating texture or over a mesh's surface.
import { Geometry, Field } from '../geo/geometry.js';
import { fail } from '../errors.js';
import { trapGpuErrors } from '../host/gpu.js';
import { codeHelpers } from './code.js';
import { plannedFits, plannedWork } from '../geo/limits.js';

const PRESET_NAMES = ['maze', 'coral', 'spots', 'mitosis', 'worms', 'holes', 'waves'];
// the largest seed spot (texels, or mesh edges), and the most cells the seeds may visit in all: each spot is painted cell by
// cell (a texture's square round it; on a mesh, every point tested), checked before the first
const PATTERN_MAX_SEED_SIZE = 256, PATTERN_SEED_WORK = 1 << 28;

// What the pattern solver allocates for N cells, buffer by buffer, in values (src/solvers/pattern.js createPattern,
// readback): the pair (u, v) twice, the first copied from the start, the second new, each on the GPU and in the array
// three.js keeps of it; on a mesh, each point's neighbours' offsets, the neighbours and their weights (E of them), copied
// and on the GPU; read back, the pair and u and v apart.
function patternBuffers(N, E) {
  return [
    [2 * N, "start's copy"], [2 * N, 'cells'], [2 * N, "cells' second buffer"], [2 * N, "cells' second buffer (the array three.js keeps of it)"],
    ...(E === null ? [] : [[N + 1, "neighbours' offsets"], [N + 1, "neighbours' offsets' copy"], [E, 'neighbours'], [E, "neighbours' copy"], [E, 'weights'], [E, "weights' copy"]]),
    [2 * N, 'cells read back'], [N, 'u read back'], [N, 'v read back'],
  ];
}
// The work a pattern run does on the GPU (geo/limits.js WORK_LIMITS.pattern), in cell steps: every cell (a texel; on a mesh a
// point and each of its neighbours, which its step reads one by one), every step (they run in pairs: an odd count one more),
// and PATTERN_AFTER steps' worth for the start and the read-back; a small texture or mesh counts as PATTERN_FLOOR cells
// (each step's dispatch takes its time whatever the size), and a mesh as at least PATTERN_DEGREE cells for each neighbour
// of its busiest point (one thread reads them one after another, and a step lasts as long as it does). cells: N, or N +
// neighbours on a mesh; most: the busiest point's neighbours (0 on a texture). { units, product }
const PATTERN_FLOOR = 1 << 16, PATTERN_AFTER = 64, PATTERN_DEGREE = 2048;
export function patternWork(cells, steps, most = 0) {
  const run = steps + steps % 2, per = Math.max(cells, PATTERN_FLOOR, most * PATTERN_DEGREE);
  const why = per === cells ? '' : per === PATTERN_FLOOR ? `, counted as ${PATTERN_FLOOR},` : `, counted as ${PATTERN_DEGREE} for each of the ${most} neighbours of its busiest point,`;
  return { units: per * (run + PATTERN_AFTER), product: `cell steps (${cells} cells${why} x (${run} steps + ${PATTERN_AFTER}))` };
}
const pattern = {
  name: 'pattern', version: 1, category: 'fields',
  summary: "Turing patterns by reaction and diffusion (Gray-Scott): mazes (a brain coral's grooves), spots, worms and stripes (fish markings, a clam's mantle), holes, dividing cells; set by a preset or the feed and kill rates. Without an input: a texture that repeats (an atlas field with layers u and v). With a mesh: over its surface (point attributes u and v). A stretch lines it up along a direction.",
  inputs: { min: 0, max: 1, doc: 'Optional mesh (polygons): the pattern grows over its points, neighbours by its edges.' },
  settings: {
    preset: { type: 'enum', values: PRESET_NAMES, default: 'maze' },
    feed: { type: 'number', default: -1, doc: "Feed rate (in place of the preset's; -1: the preset's)." },
    kill: { type: 'number', default: -1, doc: "Kill rate (-1: the preset's)." },
    res: { type: 'int', default: 256, min: 8, max: 4096, doc: 'Texels per side of the texture.' },
    scale: { type: 'number', default: 1, min: 0.25, max: 1, doc: 'Diffusion scale: the pattern grows with its square root (1: the widest the texture holds stably).' },
    steps: { type: 'int', default: 6000, min: 0, max: 200000 },
    seeds: { type: 'int', max: 100000, default: 40, min: 0, doc: 'Spots of v to start from (more: a more even pattern sooner).' },
    seedSize: { type: 'number', default: 4, min: 0.5, max: PATTERN_MAX_SEED_SIZE, doc: `Their radius (texels, or mesh edges), at most ${PATTERN_MAX_SEED_SIZE}.` },
    noise: { type: 'number', default: 0.02, min: 0, max: 1, doc: 'A little random v everywhere.' },
    stretch: { type: 'vec4', default: [1, 0, 0, 1], doc: '[x, y, z, k]: diffuse k times faster along this direction (stripes across it on a texture, along it on a mesh); k 1: no stretch.' },
    seed: { type: 'int', default: 0 },
  },
  reads: ['polygons: P (with a mesh)'], writes: ["atlas field 'pattern' (layers u, v) or point attributes u, v", 'detail.pattern'],
  example: "g.pattern('grooves', dome, { preset: 'maze', steps: 8000 })",
  pitfalls: ['On a mesh the pattern is measured in edges: about ten across a stripe. Subdivide a coarse mesh first.', 'Most presets settle within a few thousand steps; waves never settle.'],
  cook: async (ctx, [mesh], s) => {
    const { createPattern, PRESETS, meshNeighbours } = await import('../solvers/pattern.js');
    const pr = PRESETS[s.preset], feed = s.feed >= 0 ? s.feed : pr.feed, kill = s.kill >= 0 ? s.kill : pr.kill;
    const { randf } = codeHelpers(s.seed);
    let N, topo = null, P = null, W = s.res;
    if (mesh) {
      if (!mesh.primCount) fail('bad_input', 'The pattern grows over a mesh: the input has no polygons.');
      // (the polygons as plain arrays, and each point's neighbours found through a map of its own: an entry, a key and a
      // weight, for each way along each edge, at most twice the corners; then in plain arrays and typed ones)
      const V = mesh.vertCount, np = mesh.pointCount;
      ctx.reserve(2 * (V + mesh.primCount), "the mesh's polygons (plain arrays)");
      ctx.reserve(8 * np + 8 * V, "the points' neighbour maps");
      ctx.reserve(8 * V, "the neighbours and their weights (plain arrays)");
      ctx.reserve(np + 1 + 4 * V, "the neighbours' offsets, the neighbours and their weights");
      P = mesh.P; const polys = []; for (let p = 0; p < mesh.primCount; p++) { const a = mesh.primStart[p], b = mesh.primStart[p + 1]; const poly = []; for (let v = a; v < b; v++) poly.push(mesh.vertPoint[v]); polys.push(poly); }
      topo = meshNeighbours(P, polys); N = topo.count;
    } else N = W * W;
    // the work, before the start is made or the GPU is asked for (patternWork: on a mesh each point and its neighbours, and
    // the busiest point's)
    let most = 0; if (mesh) for (let i = 0; i < N; i++) most = Math.max(most, topo.offsets[i + 1] - topo.offsets[i]);
    const pw = patternWork(mesh ? N + topo.neighbours.length : N, s.steps, most);
    plannedWork(ctx.limits, 'pattern', pw.units, { where: 'pattern', product: pw.product, ask: mesh ? 'Fewer steps, or a coarser mesh' : 'Fewer steps, or a smaller res' });
    // (the cells the seed spots visit: a texture's square round each, a mesh's every point for each)
    const work = s.seeds * (mesh ? N : (2 * Math.ceil(s.seedSize) + 2) ** 2);
    if (!(work <= PATTERN_SEED_WORK)) ctx.fail('setting_range', `${s.seeds} seed spots would visit ${work} cells, more than ${PATTERN_SEED_WORK}.`, { hint: mesh ? 'Fewer seeds on a mesh this size.' : 'Fewer seeds, or a smaller seedSize.' });
    // what the node comes out with (u and v at every cell) and what it holds while it cooks (the start, the solver's buffers
    // on the GPU and read back), before any is made or the GPU is asked for
    plannedFits(ctx.limits, { values: 2 * N }, mesh ? `pattern (u and v at ${N} points)` : `pattern (a texture of ${W} x ${W} texels, u and v)`);
    for (const [v, what] of patternBuffers(N, mesh ? topo.neighbours.length : null)) ctx.reserve(v, `the pattern solver's ${what} (${N} cells)`);
    // the start: u everywhere, spots of v at random cells (on a mesh, the points within seedSize edges of a random point)
    const init = ctx.alloc(Float32Array, N * 2, "the pattern's start");
    for (let i = 0; i < N; i++) { init[i * 2] = 1; init[i * 2 + 1] = s.noise * randf(i * 1.618 + 0.5); }
    if (mesh) {
      let edge = 0; for (let i = 0; i < topo.weights.length; i++) edge += 1 / Math.sqrt(topo.weights[i]); edge /= Math.max(1, topo.weights.length);
      const r = s.seedSize * edge;
      for (let k = 0; k < s.seeds; k++) { const c = Math.floor(randf(k * 7.3 + 1) * N); for (let i = 0; i < N; i++) if (Math.hypot(P[i * 3] - P[c * 3], P[i * 3 + 1] - P[c * 3 + 1], P[i * 3 + 2] - P[c * 3 + 2]) < r) { init[i * 2] = 0.5; init[i * 2 + 1] = 0.25; } }
    } else {
      for (let k = 0; k < s.seeds; k++) {
        const cx = randf(k * 7.3 + 1) * W, cy = randf(k * 7.3 + 2) * W, r = s.seedSize;
        for (let y = Math.floor(cy - r); y <= cy + r; y++) for (let x = Math.floor(cx - r); x <= cx + r; x++) if (Math.hypot(x - cx, y - cy) <= r) { const i = ((y + W) % W) * W + ((x + W) % W); init[i * 2] = 0.5; init[i * 2 + 1] = 0.25; }
      }
    }
    const gpu = await ctx.gpu();
    const sim = createPattern(gpu.renderer, { width: W, height: W, mesh: topo, feed, kill, du: s.scale, dv: s.scale * 0.5, init, stretch: s.stretch });
    let out;
    await trapGpuErrors(gpu, 'the pattern', async () => { for (let k = 0; k < s.steps; k += 500) { sim.step(Math.min(500, s.steps - k)); await gpu.device.queue.onSubmittedWorkDone(); } out = await sim.readback(); });
    // stats: mean, contrast, how much is v, and the stripes' spacing (texture: from crossings of the mean along rows)
    let mean = 0; for (let i = 0; i < N; i++) mean += out.v[i] / N;
    let sd = 0, cover = 0; for (let i = 0; i < N; i++) { sd += (out.v[i] - mean) ** 2 / N; if (out.v[i] > 0.2) cover++; }
    const detail = { preset: s.preset, feed, kill, steps: s.steps, cells: N, meanV: +mean.toPrecision(5), contrast: +Math.sqrt(sd).toPrecision(5), coverage: +(cover / N).toPrecision(5) };
    let g;
    if (mesh) {
      g = mesh.clone(); g.points.set('u', 'f32', 1, out.u); g.points.set('v', 'f32', 1, out.v);
    } else {
      let cross = 0; for (let y = 0; y < W; y += 4) for (let x = 0; x < W; x++) { const a = out.v[y * W + x] - mean, b = out.v[y * W + (x + 1) % W] - mean; if ((a < 0) !== (b < 0)) cross++; }
      detail.spacing = +(2 * W * Math.ceil(W / 4) / Math.max(cross, 1)).toPrecision(5);
      const f = new Field({ kind: 'atlas', dims: [W, W], dx: 1 }); f.setLayer('u', out.u); f.setLayer('v', out.v);
      g = new Geometry(); g.fields.set('pattern', f);
    }
    g.detail.pattern = detail;
    return g;
  },
};

export default [pattern];
