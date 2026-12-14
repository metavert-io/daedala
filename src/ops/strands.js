// strands: seaweed, kelp, eelgrass, streamers, grass on the GPU (src/solvers/strands.js): chains held at their roots that float
// up and stream with the flow under water and fall and lie on the ground in the air.
import { Geometry } from '../geo/geometry.js';
import { fail } from '../errors.js';
import { trapGpuErrors } from '../host/gpu.js';
import { nodeMemory, plannedFits, plannedWork } from '../geo/limits.js';

// what one frame's read back from the GPU costs, in terms of the record's search (geo/limits.js WORK_LIMITS.strandsRecord)
const RECORD_READ = 1 << 15;
// The record's search, as it runs below: over the second half of the frames (when there are more than 8), frequencies from
// one cycle per half up to a quarter of the frame rate in steps of an eighth of a cycle: { half, freqs, terms }
export function tipSearch(frames, fps) {
  if (!(frames > 8)) return { half: 0, freqs: 0, terms: 0 };
  const half = frames - Math.floor(frames / 2), dur = half / fps;
  let freqs = 0;
  for (let f = 1 / dur; f <= fps / 4; f += 1 / (8 * dur)) freqs++;
  return { half, freqs, terms: half * freqs };
}
// The work a record does (geo/limits.js WORK_LIMITS.strandsRecord), in terms of its search: the search's, and RECORD_READ
// for each frame read back. { units, product }
export function recordWork(frames, fps) {
  const q = tipSearch(frames, fps);
  return { units: q.terms + RECORD_READ * frames, product: `terms (${q.half} frames x ${q.freqs} frequencies in its search, and ${frames} frames read back x ${RECORD_READ})` };
}
// The work a run does (geo/limits.js WORK_LIMITS.strands), in node steps: every node of every strand, each substep of every
// frame and the two steps after them that measure how it moves; a small bed counts as STEP_FLOOR nodes (each substep is a
// dispatch on the GPU, which takes about as long as a pass over that many nodes, however few it moves). { units, product }
const STEP_FLOOR = 1 << 16;
export function strandsWork(nodes, frames, substeps) {
  return { units: Math.max(nodes, STEP_FLOOR) * (frames * substeps + 2), product: `node steps (${nodes} nodes${nodes < STEP_FLOOR ? `, counted as ${STEP_FLOOR},` : ''} x (${frames} frames x ${substeps} substeps + 2))` };
}
// What the strand solver allocates for n strands of m nodes, buffer by buffer, in values (src/solvers/strands.js
// createStrands, readback): per node its place and its last place (vec4s), per strand its rest direction (a vec4), and a
// ground's heights (copied, ground cells of them) when there is one: each on the GPU and in the array three.js keeps of it;
// a solid's distances on the GPU (sdf cells of them: three.js keeps the input's own array). Read back at the end, three
// times (the end and the two steps after it, all held): the places and the buffers they are sliced from.
export function strandsBuffers(n, m, { ground = 0, sdf = 0 } = {}) {
  const both = (v, what) => [[v, `${what} on the GPU`], [v, `${what} (the array three.js keeps of it)`]];
  return [
    ...both(4 * n * m, "nodes' places"), ...both(4 * n * m, "nodes' last places"), ...both(4 * n, "strands' rest directions"),
    ...(ground ? both(ground, "ground's heights") : []), ...(sdf ? [[sdf, "solid's distances on the GPU"]] : []),
    ...['the end', 'a step after it', 'two steps after it'].flatMap(when => [[4 * n * m, `places read back (${when})`], [4 * n * m, `the buffer they are sliced from (${when})`]]),
  ];
}

const strands = {
  name: 'strands', version: 2, category: 'simulate',
  summary: 'Seaweed, kelp, seagrass, soft corals, streamers, grass: a chain of nodes from each root point that, under the water level, floats up (buoyancy) and streams with the flow and the surge, springing back toward its rest direction, and above it falls and lies on the ground (a height field input), kept out of solids (an sdf input), with stiffness and friction. Outputs one polyline per strand.',
  inputs: { min: 1, max: 3, doc: "Root points (attributes used if present: dir (vec3, the strand's starting direction), length), then an optional ground (its first height field), then an optional solid (a volume field from sdf) to keep out of." },
  settings: {
    nodes: { type: 'int', default: 6, min: 2, max: 64 },
    length: { type: 'number', default: 0.5, min: 0.001, doc: 'Strand length (m) where the points have no length attribute.' },
    seconds: { type: 'number', max: 3600, default: 3, min: 0 },
    fps: { type: 'int', default: 60, min: 1, max: 1000 },
    substeps: { type: 'int', default: 2, min: 1, max: 100 },
    level: { type: 'number', default: -1e9, doc: 'The water level (m): nodes below it are in the water.' },
    tide: {
      type: 'object', default: {}, doc: "The water moving from level to another, linearly: { to: -0.3, seconds: 3 } (a tide going out or coming in; seconds defaults to the whole run), with swell: [amplitude m, period s] rocking it up and down. {}: it stays at level.",
      check: (v, key, op, node) => {
        if (!Object.keys(v).length) return {};
        const okSwell = v.swell === undefined || (Array.isArray(v.swell) && v.swell.length === 2 && v.swell.every(Number.isFinite) && v.swell[1] > 0);
        if (!Number.isFinite(v.to ?? 0) || (v.seconds !== undefined && !(Number.isFinite(v.seconds) && v.seconds > 0)) || !okSwell || Object.keys(v).some(k => !['to', 'seconds', 'swell'].includes(k))) fail('setting_type', `tide must be { to: level, seconds > 0, swell: [amplitude, period] }, got ${JSON.stringify(v)} (node '${node}').`, { node, op: op.name });
        return { to: v.to, seconds: v.seconds ?? 0, swell: v.swell ?? [0, 1] };
      },
    },
    wetBand: { type: 'number', default: 0.05, min: 0, doc: 'Depth (m) over which a node passes from floating to lying in the air: its buoyancy, drag and stiffness blend across it, with extra damping, so strands settle as the water leaves instead of bobbing at the surface.' },
    flow: { type: 'vec3', default: [0, 0, 0], doc: "The water's velocity (m/s)." },
    wind: { type: 'vec3', default: [0, 0, 0] },
    gravity: { type: 'number', default: 9.81 },
    buoyancy: { type: 'number', default: 3, doc: 'Upward pull in the water (m/s^2): rockweed with its air bladders about 3, eelgrass about 1.' },
    drag: { type: 'number', default: 4, min: 0, doc: "Pull toward the water's flow (1/s)." },
    airDrag: { type: 'number', default: 0.6, min: 0 },
    stiffness: { type: 'number', default: 0.25, min: 0, max: 1 },
    friction: { type: 'number', default: 0.6, min: 0, max: 1, doc: 'Share of its sliding a node keeps each step on the ground.' },
    restore: { type: 'number', default: 0, min: 0, doc: 'Under water, how fast (per second) each strand springs back toward its starting direction: seagrass and soft corals stand back up; kelp (0) just floats.' },
    surge: { type: 'vec4', default: [0, 0, 0, 8], doc: "The waves' to-and-fro near the bottom: [x, y, z] the water's swing (m/s) and its period (s)." },
    surgeLength: { type: 'number', default: 60, min: 0.1, doc: "The surge's wavelength along its swing (m): strands that far apart sway together." },
    radius: { type: 'number', default: 0.01, min: 0, doc: 'Kept this far off the ground and solids (m).' },
    record: { type: 'bool', default: false, doc: "Record the tips' mean position every frame: detail.strands.tips (the series) and its period (the dominant one over the second half)." },
  },
  reads: ['P', 'dir?', 'length?', 'height fields (second input)'], writes: ['polylines: P, strand', 'detail.strands (strands, nodes, seconds, meanTipRise, meanSpeed: m/s and meanAccel: m/s^2 over the last steps: jitter shows in the acceleration)'],
  example: "g.strands('weed', roots, { level: 0.4, flow: [0.3, 0, 0], buoyancy: 3, seconds: 4 })",
  pitfalls: ['Pages drive the solver live with level, flow and ground as TSL functions (daedala/solvers/strands).'],
  cook: async (ctx, [src, groundGeo, solid], s) => {
    const n = src.pointCount; if (!n) ctx.fail('nothing_to_simulate', 'No root points.');
    // what it makes, counted before anything is made or the GPU is asked for: a chain of `nodes` from every root (P and
    // strand each, one polyline a root)
    const M = s.nodes, steps = Math.round(s.seconds * s.fps);
    plannedFits(ctx.limits, { points: n * M, prims: n, vertices: n * M, values: 4 * n * M }, `strands (${n} roots of ${M} nodes)`);
    // record: the series' search for its period, over the second half of the frames (tipSearch: the terms it sums), and
    // the frames read back from the GPU to make the series (RECORD_READ terms' worth each), counted before the run
    if (s.record) { const work = recordWork(steps, s.fps); plannedWork(ctx.limits, 'strandsRecord', work.units, { where: 'strands\' record', product: work.product, ask: 'Fewer seconds or frames per second, or record: false' }); }
    // the run: every node, each substep (strandsWork), held to its budget before the GPU is asked for
    const work = strandsWork(n * M, steps, s.substeps);
    plannedWork(ctx.limits, 'strands', work.units, { where: 'strands', product: work.product, ask: 'Fewer roots or nodes, fewer seconds or frames per second, or fewer substeps' });
    // record's series, the tips' mean every frame (three numbers), in a typed array counted with what the node holds
    const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'strands');
    const series = s.record ? mem.alloc(Float32Array, 3 * steps, "record's series (the tips' mean every frame)") : null;
    if (s.record) mem.reserve(4, "the tips' read-back (a vec4 a frame, one at a time)");
    const P = src.P, dirA = src.points.has('dir') ? src.points.data('dir') : null, lenA = src.points.has('length') ? src.points.data('length') : null;
    const dirs = mem.alloc(Float32Array, n * 3, "the strands' directions"), lengths = mem.alloc(Float32Array, n, "the strands' lengths");
    const roots = mem.alloc(Float32Array, P.length, "the roots' copy"); roots.set(P);
    for (let i = 0; i < n; i++) { if (dirA) dirs.set([dirA[i * 3], dirA[i * 3 + 1], dirA[i * 3 + 2]], i * 3); else dirs[i * 3 + 1] = 1; lengths[i] = lenA ? lenA[i] : s.length; }
    const hf = groundGeo ? [...groundGeo.fields.values()].find(f => f.kind === 'height' && f.layers.has('height')) : null;
    if (groundGeo && !hf) fail('missing_layer', 'The ground input has no height field with a height layer.');
    // and the solver's buffers, the arrays three.js keeps of them and what is read back at the end (strandsBuffers), counted
    // before the GPU is asked for
    const sv = solid ? [...solid.fields.values()].find(f => f.kind === 'volume' && f.layers.has('sdf')) : null;
    for (const [v, what] of strandsBuffers(n, M, { ground: hf ? hf.layer('height').length : 0, sdf: sv ? sv.layer('sdf').length : 0 })) mem.reserve(v, `the strand solver's ${what} (${n} strands of ${M} nodes)`);
    const gpu = await ctx.gpu();
    const { createStrands } = await import('../solvers/strands.js'), T = await import('three/tsl');
    let ground;
    if (hf) {
      const hb = T.instancedArray(Float32Array.from(hf.layer('height')), 'float').toReadOnly(), [nx, nz] = hf.dims;
      ground = xz => { const qx = xz.x.sub(hf.origin[0]).div(hf.dx).sub(0.5), qz = xz.y.sub(hf.origin[2]).div(hf.dx).sub(0.5), fx = T.floor(qx), fz = T.floor(qz), tx = qx.sub(fx), tz = qz.sub(fz);
        const at = (a, b) => hb.element(T.clamp(T.int(fz).add(b), 0, nz - 1).mul(nx).add(T.clamp(T.int(fx).add(a), 0, nx - 1)));
        return T.mix(T.mix(at(0, 0), at(1, 0), tx), T.mix(at(0, 1), at(1, 1), tx), tz); };
    }
    let sdf = null;
    if (solid) {
      const vf = [...solid.fields.values()].find(f => f.kind === 'volume' && f.layers.has('sdf'));
      if (!vf) fail('missing_layer', 'The solid input has no volume field with an sdf layer.', { hint: 'Make one with g.sdf(...).' });
      sdf = (await import('../solvers/sdf.js')).createSdf({ data: vf.layer('sdf'), dims: vf.dims, origin: vf.origin, dx: vf.dx }).tsl;
    }
    const lv = T.uniform(s.level), end = s.tide.to ?? s.level, fall = s.tide.seconds || s.seconds, sw = s.tide.swell ?? [0, 1];
    const levelAt = t => s.level + (end - s.level) * Math.min(1, t / fall) + sw[0] * Math.sin(2 * Math.PI * t / sw[1]);
    const sim = createStrands(gpu.renderer, { roots, dirs, lengths, nodes: s.nodes, gravity: s.gravity, buoyancy: s.buoyancy, drag: s.drag, airDrag: s.airDrag, stiffness: s.stiffness, friction: s.friction, wetBand: s.wetBand,
      restore: s.restore, radius: s.radius, sdf, surge: { amplitude: s.surge.slice(0, 3), period: s.surge[3], wavelength: s.surgeLength },
      level: () => lv, flow: () => T.vec3(...s.flow), wind: () => T.vec3(...s.wind), ground });
    const h = 1 / (s.fps * s.substeps);
    let out, speed = 0, accel = 0;
    await trapGpuErrors(gpu, 'the strand solver', async () => {
      for (let k = 0; k < steps; k++) {
        for (let j = 0; j < s.substeps; j++) { lv.value = levelAt((k * s.substeps + j + 1) * h); sim.step(h); }
        if (s.record) { sim.recordTips(); series.set(new Float32Array(await gpu.renderer.getArrayBufferAsync(sim.tips.value)).subarray(0, 3), 3 * k); }
        else if (k % 30 === 29) await gpu.device.queue.onSubmittedWorkDone();
      }
      out = await sim.readback();
      // how it moves at the end: its speed over the next step, and its acceleration over the next two (jitter shows there)
      let extra = 0;
      const next = async () => { lv.value = levelAt((steps * s.substeps + ++extra) * h); sim.step(h); return sim.readback(); };
      const b = await next(), c = await next();
      for (let i = 0; i < out.length; i += 4) { speed += Math.hypot(b[i] - out[i], b[i + 1] - out[i + 1], b[i + 2] - out[i + 2]) / h; accel += Math.hypot(c[i] - 2 * b[i] + out[i], c[i + 1] - 2 * b[i + 1] + out[i + 1], c[i + 2] - 2 * b[i + 2] + out[i + 2]) / (h * h); }
      speed /= out.length / 4; accel /= out.length / 4;
    });
    const pts = new Float32Array(n * M * 3), strand = new Int32Array(n * M), polys = [];
    for (let i = 0; i < n * M; i++) { pts.set([out[i * 4], out[i * 4 + 1], out[i * 4 + 2]], i * 3); strand[i] = Math.floor(i / M); }
    for (let i = 0; i < n; i++) polys.push(Array.from({ length: M }, (_, k) => i * M + k));
    const g = Geometry.fromPositions(pts); g.setPolys(polys, false); g.points.set('strand', 'i32', 1, strand);
    let tipRise = 0; for (let i = 0; i < n; i++) tipRise += pts[(i * M + M - 1) * 3 + 1] - P[i * 3 + 1];
    g.detail.strands = { strands: n, nodes: M, seconds: steps / s.fps, meanTipRise: tipRise / n, meanSpeed: speed, meanAccel: accel };
    if (s.record && steps > 8) {
      // over the second half: each axis's mean and spread, and the period of the axis that swings most (a direct Fourier sum)
      const h0 = Math.floor(steps / 2), nh = steps - h0, at = (t, c) => series[(h0 + t) * 3 + c];
      const sum = f => { let a = 0; for (let t = 0; t < nh; t++) a += f(t); return a; };
      const m = [0, 1, 2].map(c => sum(t => at(t, c)) / nh);
      const sd = [0, 1, 2].map(c => Math.sqrt(sum(t => (at(t, c) - m[c]) ** 2) / nh)), c = sd.indexOf(Math.max(...sd)), dur = nh / s.fps;
      let best = 0, peak = 0;
      for (let f = 1 / dur; f <= s.fps / 4; f += 1 / (8 * dur)) { let re = 0, im = 0; for (let t = 0; t < nh; t++) { const ph = 2 * Math.PI * f * t / s.fps; re += (at(t, c) - m[c]) * Math.cos(ph); im += (at(t, c) - m[c]) * Math.sin(ph); } const a = Math.hypot(re, im); if (a > peak) { peak = a; best = f; } }
      g.detail.strands.tips = { mean: m, spread: sd, axis: 'xyz'[c], period: best > 0 ? 1 / best : null };
    }
    return g;
  },
};

export default [strands];
