// rope: fixed lines and handlines between anchors in the weather (src/solvers/rope.js, on the cables solver).
import { Geometry } from '../geo/geometry.js';
import { createRope, groundFromHeights, ropeMemory, ropeNodes, ROPE_MODELS, workingLimit } from '../solvers/rope.js';
import { nodeMemory, plannedFits, plannedWork } from '../geo/limits.js';

const MODELS = Object.keys(ROPE_MODELS);

// The work a rope does (geo/limits.js WORK_LIMITS.rope), in constraint passes: every node, every frame (one when only
// weather hours pass): its weather and wind (about 32 passes' worth), each substep's step (3) and each of its constraint
// passes (1). A line that falls asleep skips frames: counted as if none did. { units, product }
export function ropeWork(nodes, { seconds, fps, substeps, iterations, hours = 0 }) {
  const steps = Math.round(seconds * fps), frames = steps || (hours > 0 ? 1 : 0);
  return { units: nodes * frames * (32 + substeps * (iterations + 3)), product: `node passes (${nodes} nodes x ${frames} frames x (32 + ${substeps} substeps x (${iterations} iterations + 3)))` };
}

const rope = {
  name: 'rope', version: 1, category: 'simulate',
  summary: "Ropes tied between anchors in the weather: kernmantle models (weight, stretch, strength), each span sagging as a catenary, wind drag across the rope (still in calm air, bowing and flapping in gusts), snow caught on the rope, rime growing into the wind, and burial where a snow surface covers it. Outputs the lines as they hang, with rime, snow, burial and tension per point.",
  inputs: { min: 1, max: 2, doc: 'Polylines, one per rope, drawn along their course; points with pin > 0.5 are anchors (the ends always are). Optional second input: a height field (layer height) the ropes lie on, with a snow depth layer for burial.' },
  settings: {
    model: { type: 'enum', values: MODELS, default: 'static-10.5', doc: `The rope (a prim attribute model, an index into this list, overrides it per line): ${MODELS.map(k => `${k} (${ROPE_MODELS[k].label})`).join(', ')}.` },
    slack: { type: 'number', default: 0.03, min: 0, max: 0.5, doc: 'Extra rope per span as a share of the chord between its anchors.' },
    segment: { type: 'number', default: 0.5, min: 0.02, doc: 'Node spacing along the rope (m).' },
    wind: { type: 'vec3', default: [0, 0, 0], doc: 'Wind (m/s).' },
    gust: { type: 'number', default: 0, min: 0, max: 1, doc: 'Turbulence on the rope\'s scale: the wind varies by this share along it and half as much across it.' },
    snowfall: { type: 'number', default: 0, min: 0, doc: 'Snowfall (mm of water an hour).' },
    lwc: { type: 'number', default: 0, min: 0, doc: 'Supercooled liquid water in the air (g/m^3): cloud or freezing fog, which freezes on the rope as rime.' },
    temperature: { type: 'number', default: -8, doc: 'Air temperature (C): wet snow near 0 C sticks; rime is harder in strong wind near freezing.' },
    hours: { type: 'number', max: 87600, default: 0, min: 0, doc: 'Weather hours that pass during the run (snow and rime build over these while the rope moves for `seconds`).' },
    seconds: { type: 'number', max: 3600, default: 8, min: 0 },
    fps: { type: 'int', default: 60, min: 1, max: 10000 },
    substeps: { type: 'int', default: 24, min: 1, max: 1000 },
    iterations: { type: 'int', default: 4, min: 1, max: 100 },
    damping: { type: 'number', default: 0.2, min: 0 },
    layer: { type: 'string', default: 'height', doc: 'The second input\'s ground layer.' },
    snowLayer: { type: 'string', default: '', doc: 'The second input\'s snow depth layer (m) for burial; empty: no burial.' },
    friction: { type: 'number', default: 0.6, min: 0, max: 1 },
    free: { type: 'bool', default: false, doc: 'Leave each rope\'s last end free (a rope hanging from one anchor, or trailing).' },
    seed: { type: 'int', default: 1 },
  },
  reads: ['P', 'pin?', 'prim model?', 'second input: height field layers'], writes: ['P', 'v', 'pin', 'u (m along the rope)', 'rime (m, the vane\'s thickness)', 'rimeDir (vec3, into the wind)', 'snow (m, the sleeve on top)', 'buried (0/1)', 'tension (N)', 'prim model, length', 'detail.rope'],
  example: "g.rope('fixed', lines, { model: 'static-10.5', slack: 0.03, wind: [18, 0, 4], gust: 0.4, lwc: 0.3, hours: 3, seconds: 10 })",
  pitfalls: ['Ropes do not collide with each other, nor with meshes: give the ground as a height field.', 'detail.rope.peakTension is the most any link carried during the run (gusts included); compare it with detail.rope.limit, the working limit (0.3 of the weakest rope\'s rated strength).'],
  cook(ctx, [src, terrain], s) {
    const SP = src.P, pinA = src.points.has('pin') ? src.points.data('pin') : null, modelA = src.prims.has('model') ? src.prims.data('model') : null;
    const lines = [];
    // (a line's drawn points, copied into a plain array one line at a time: the most one has, counted once)
    let most = 0; for (let p = 0; p < src.primCount; p++) most = Math.max(most, src.primStart[p + 1] - src.primStart[p]);
    (ctx.alloc ? ctx : nodeMemory(ctx.limits, 'rope')).reserve(2 * most, `a line's drawn points (a plain array: ${most}, the most one has)`);
    for (let p = 0; p < src.primCount; p++) {
      const a = src.primStart[p], b = src.primStart[p + 1];
      if (b - a < 2) continue;
      const ids = Array.from(src.vertPoint.subarray(a, b)), points = ids.map(i => [SP[i * 3], SP[i * 3 + 1], SP[i * 3 + 2]]);
      const anchors = ids.map((i, k) => (pinA && pinA[i] > 0.5 ? k : -1)).filter(k => k >= 0);
      const model = modelA ? MODELS[Math.round(modelA[p])] : s.model;
      if (!model) ctx.fail('setting_range', `Prim ${p} has model ${modelA[p]}: there are ${MODELS.length} models (0..${MODELS.length - 1}).`);
      lines.push({ id: p, points, anchors: s.free ? anchors.filter(k => k < points.length - 1) : anchors, model, ends: s.free ? 'first' : 'both' });
    }
    if (!lines.length) ctx.fail('missing_geometry', 'rope needs polylines (two or more points each); the input has none.', { hint: "The route op's output: 'lines' gives fixed lines with pin at their anchors." });
    let ground = null;
    if (terrain) {
      const F = [...terrain.fields.values()].find(f => f.kind === 'height' && f.layers.has(s.layer));
      if (!F) ctx.fail('missing_layer', `The second input has no height field with a '${s.layer}' layer.`);
      if (s.snowLayer && !F.layers.has(s.snowLayer)) ctx.fail('missing_layer', `The height field has no snow layer '${s.snowLayer}'.`, { hint: `Layers: ${[...F.layers.keys()].join(', ')}` });
      ground = groundFromHeights({ nx: F.dims[0], nz: F.dims[1], dx: F.dx, origin: [F.origin[0] + F.dx / 2, F.origin[2] + F.dx / 2], height: F.layer(s.layer), snow: s.snowLayer ? F.layer(s.snowLayer) : null });
    }
    // (the ropes' nodes, each span's course over the segment, held to the node's limits before any is made: each node P, v,
    // pin, u, tension, rime, rimeDir, snow, buried; each line model and length)
    const nodes = ropeNodes({ lines, segment: s.segment });
    plannedFits(ctx.limits, { points: nodes, vertices: nodes, prims: lines.length, values: 15 * nodes + 2 * lines.length }, `rope (${lines.length} lines of ${nodes} nodes at a segment of ${s.segment} m)`);
    // the work, before the rope is made (ropeWork)
    const steps = Math.round(s.seconds * s.fps), dt = 1 / s.fps, work = ropeWork(nodes, s);
    plannedWork(ctx.limits, 'rope', work.units, { where: 'rope', product: work.product, ask: 'Fewer seconds or frames per second, fewer substeps or iterations, or a longer segment' });
    // and what the rope holds while it runs (ropeMemory: its arrays, each line's cables, the air at each node and the
    // ground's plane cache), and each line's tensions read for the output, before it is made
    const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'rope');
    for (const [v, what] of ropeMemory(nodes, { ground: !!ground, wind: true })) mem.reserve(v, `the rope's ${what} (${nodes} nodes)`);
    mem.reserve(nodes, `the lines' tensions read for the output (${nodes} nodes)`);
    const sim = createRope({ lines, segment: s.segment, slack: s.slack, ground, friction: s.friction, damping: s.damping, substeps: s.substeps, iterations: s.iterations, seed: s.seed });
    const env = { wind: s.wind, gust: s.gust, snowfall: s.snowfall, lwc: s.lwc, temperature: s.temperature, snowSurface: ground?.snowSurface ?? null, timeScale: s.seconds > 0 ? s.hours * 3600 / s.seconds : 0 };
    let maxSpeed = 0;
    for (let k = 0; k < steps; k++) sim.step(dt, env);
    if (!steps && s.hours > 0) { env.timeScale = 1; sim.step(s.hours * 3600, { ...env, wind: null }); }
    // out: one polyline per rope, its nodes as they hang
    const n = sim.nodes, pin = new Float32Array(n), v = new Float32Array(n * 3), tension = new Float32Array(n), polys = [], u = new Float32Array(n), rime = new Float32Array(n), snow = new Float32Array(n), buried = new Float32Array(n);
    for (const L of sim.lines) {
      const T = L.sim.tension(), poly = [];
      for (let i = 0; i < L.count; i++) {
        const g = L.first + i; poly.push(g);
        pin[g] = L.pinned[i];
        for (let c = 0; c < 3; c++) v[g * 3 + c] = L.sim.V[i * 3 + c];
        maxSpeed = Math.max(maxSpeed, Math.hypot(L.sim.V[i * 3], L.sim.V[i * 3 + 1], L.sim.V[i * 3 + 2]));
        tension[g] = Math.max(i > 0 ? T[i - 1] : 0, i < L.count - 1 ? T[i] : 0);
        rime[g] = sim.state[g * 4]; snow[g] = sim.state[g * 4 + 1]; buried[g] = sim.state[g * 4 + 2]; u[g] = sim.state[g * 4 + 3];
      }
      polys.push(poly);
    }
    const g = Geometry.fromPositions(Float32Array.from(sim.positions));
    g.setPolys(polys, false);
    g.points.set('v', 'f32', 3, v); g.points.set('pin', 'f32', 1, pin); g.points.set('u', 'f32', 1, u); g.points.set('tension', 'f32', 1, tension);
    g.points.set('rime', 'f32', 1, rime); g.points.set('rimeDir', 'f32', 3, Float32Array.from(sim.rimeDir)); g.points.set('snow', 'f32', 1, snow); g.points.set('buried', 'f32', 1, buried);
    g.prims.set('model', 'f32', 1, Float32Array.from(sim.lines.map(L => MODELS.indexOf(L.model))));
    g.prims.set('length', 'f32', 1, Float32Array.from(sim.lines.map(L => L.length)));
    const rep = sim.report();
    const peak = Math.max(...rep.map(r => r.peakTension)), limit = Math.min(...rep.map(r => r.limit));
    g.detail.rope = {
      lines: rep.length, nodes: n, peakTension: peak, limit, ratio: +(Math.max(...rep.map(r => r.peakTension / r.limit))).toFixed(4),
      maxSag: Math.max(...rep.map(r => r.maxSag)), maxSpeed: +maxSpeed.toPrecision(4), rime: Math.max(...rep.map(r => r.rime)), snow: Math.max(...rep.map(r => r.snow)),
      buried: rep.reduce((a, r) => a + r.buried, 0), perLine: rep,
    };
    return g;
  },
};

export default [rope];
