// cables: hanging cables, ropes and chains (src/solvers/cables.js).
import { Geometry } from '../geo/geometry.js';
import { perlin3 } from '../rand.js';
import { createCables, cablesBuffers } from '../solvers/cables.js';
import { GEO_LIMITS, nodeMemory, overLimit, plannedFits, plannedWork } from '../geo/limits.js';

// The work cables do (geo/limits.js WORK_LIMITS.cables), in constraint passes: every node, every step, each substep's step
// with its wind (3 passes' worth) and its constraint passes (1 each). { units, product }
export function cablesWork(nodes, { seconds, fps, substeps, iterations }) {
  const steps = Math.round(seconds * fps);
  return { units: nodes * steps * substeps * (iterations + 3), product: `node passes (${nodes} nodes x ${steps} steps x ${substeps} substeps x (${iterations} iterations + 3))` };
}

const cables = {
  name: 'cables', version: 1, category: 'simulate',
  summary: "Hanging cables, ropes and chains (XPBD): each polyline becomes a chain of point masses, pinned at its ends (or where pin > 0.5), and longer than drawn by `slack`, so it sags. Gravity, wind with gusts, and damping; outputs the cables where they hang or swing, with frames if asked.",
  inputs: { min: 1, max: 1, doc: 'Polylines, one per cable, drawn between their anchors.' },
  settings: {
    segments: { type: 'int', default: 0, min: 0, max: 100000, doc: 'Cut every cable into this many even segments (0: keep the drawn points, and any pin and mass attributes on them).' },
    slack: { type: 'number', default: 0, min: -0.5, doc: 'Extra length as a share of the drawn length: 0.05 makes a cable 5% longer than the line between its points.' },
    pinEnds: { type: 'enum', values: ['both', 'first', 'last', 'none'], default: 'both', doc: 'Which ends are fixed (as well as points with pin > 0.5 when the drawn points are kept).' },
    massPerMeter: { type: 'number', default: 0.5, min: 1e-9, doc: 'kg per metre of cable; a point attribute mass (kg) adds to its nodes (a sign, a lamp).' },
    compliance: { type: 'number', default: 0, min: 0, doc: 'Stretch per newton of tension per metre (0: inextensible).' },
    damping: { type: 'number', default: 0.5, min: 0, doc: 'Share of speed lost per second (settles the swinging).' },
    drag: { type: 'number', default: 0, min: 0, doc: 'How fast the air brings a node to its own speed (1/s); 0 for no air.' },
    wind: { type: 'vec3', default: [0, 0, 0], doc: 'Wind velocity (m/s); needs drag.' },
    gust: { type: 'number', default: 0, min: 0, doc: 'Gusts: the wind varies by this share in space and time.' },
    gustFreq: { type: 'number', default: 0.3, min: 0, doc: 'How fast gusts come and go (per second).' },
    gravity: { type: 'number', default: 9.81 },
    seconds: { type: 'number', max: 3600, default: 3, min: 0 },
    fps: { type: 'int', default: 60, min: 1, max: 100000 },
    substeps: { type: 'int', default: 20, min: 1, max: 1000 },
    iterations: { type: 'int', default: 2, min: 1, max: 100, doc: 'Constraint passes per substep: long inextensible chains stretch less with more (or with more substeps).' },
    bakeFps: { type: 'int', max: 1000, default: 0, min: 0, doc: 'Frames recorded per second (0 = only the final state). Must divide fps.' },
    seed: { type: 'int', default: 0, doc: 'Seed for the gusts.' },
  },
  reads: ['P', 'pin?', 'mass?'], writes: ['P', 'v', 'frames: P', 'detail.cables'],
  example: "g.cables('wires', anchors, { segments: 30, slack: 0.04, wind: [3, 0, 1], drag: 0.8, gust: 0.5, seconds: 6 })",
  pitfalls: ['Cables pass through each other and through everything else: there are no collisions.', 'A cable drawn shorter than the distance between its pinned ends is stretched tight (compliance 0 holds it at its rest length as far as it can).'],
  cook(ctx, [src], s) {
    if (s.bakeFps && s.fps % s.bakeFps) ctx.fail('setting_range', `bakeFps (${s.bakeFps}) must divide fps (${s.fps}).`);
    const SP = src.P, pinA = !s.segments && src.points.has('pin') ? src.points.data('pin') : null, massA = !s.segments && src.points.has('mass') ? src.points.data('mass') : null;
    // what it makes, counted from the input and the settings before a node is made: every cable's nodes (its drawn points,
    // or segments + 1), each with P, v and pin, and the frames it records, every node's position in each; to the node's
    // limits, and, since the nodes are built in plain arrays first, to the builder's
    let total = 0, cablesN = 0;
    for (let p = 0; p < src.primCount; p++) { const m = src.primStart[p + 1] - src.primStart[p]; if (m >= 2) { cablesN++; total += s.segments ? s.segments + 1 : m; } }
    const steps = Math.round(s.seconds * s.fps), every = s.bakeFps ? s.fps / s.bakeFps : 0, nf = every ? Math.floor(steps / every) + 1 : 0;
    plannedFits(ctx.limits, { points: total, prims: cablesN, vertices: total, values: 7 * total + nf * total * 3 + nf }, `cables (${cablesN} cables of ${total} nodes in all${nf ? `, ${nf} frames of them` : ''})`);
    if (!(total <= GEO_LIMITS.builder)) overLimit(`cables: ${total} nodes, more than GEO_LIMITS.builder (${GEO_LIMITS.builder}) built in plain arrays`, 'Fewer segments, or fewer cables.');
    // and the work (cablesWork)
    const work = cablesWork(total, s);
    plannedWork(ctx.limits, 'cables', work.units, { where: 'cables', product: work.product, ask: 'Fewer seconds or frames per second, fewer substeps or iterations, or fewer segments' });
    // and what it holds while it runs, before any of it is made: the nodes and links as they are built (plain arrays, 8
    // bytes an element: a node's position, pin, mass and place in its polyline, and its cable's points as it is cut, 10; a
    // link's two nodes and rest length, 3), the masses and the copies handed to the solver, the solver's own arrays
    // (cablesBuffers), and the frames as they are recorded and once more joined
    const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'cables'), links0 = total - cablesN, of = `${total} nodes, ${links0} links`;
    mem.reserve(20 * total + 6 * links0, `the cables' nodes and links as they are built (${of})`);
    mem.reserve(6 * total + 3 * links0, `the nodes' masses and the copies handed to the solver (${of})`);
    for (const [v, what] of cablesBuffers(total, links0)) mem.reserve(v, `the cables solver's ${what} (${of})`);
    if (nf) { mem.reserve(nf * total * 3, `the frames (${nf} of ${total} nodes)`); mem.reserve(nf * total * 3, 'the frames joined'); }
    // (a cable's drawn points, copied into a plain array one cable at a time: the most one has, counted once)
    let most = 0; for (let p = 0; p < src.primCount; p++) most = Math.max(most, src.primStart[p + 1] - src.primStart[p]);
    mem.reserve(2 * most, `a cable's drawn points (a plain array: ${most}, the most one has)`);
    const P = [], pinned = [], extra = [], links = [], rest = [], polys = [];
    let count = 0;
    for (let p = 0; p < src.primCount; p++) {
      const a = src.primStart[p], b = src.primStart[p + 1];
      if (b - a < 2) continue;
      const ids = Array.from(src.vertPoint.subarray(a, b)), at = i => [SP[i * 3], SP[i * 3 + 1], SP[i * 3 + 2]];
      // the cable's nodes: the drawn points, or even segments along the drawn line
      let nodes = ids.map(at), src2 = ids;
      if (s.segments) {
        const cum = [0]; for (let k = 1; k < ids.length; k++) cum.push(cum[k - 1] + Math.hypot(...at(ids[k]).map((v, c) => v - at(ids[k - 1])[c])));
        const L = cum[cum.length - 1]; nodes = []; src2 = null;
        for (let i = 0, k = 1; i <= s.segments; i++) {
          const d = L * i / s.segments; while (k < ids.length - 1 && cum[k] < d) k++;
          const t = cum[k] > cum[k - 1] ? (d - cum[k - 1]) / (cum[k] - cum[k - 1]) : 0, A = at(ids[k - 1]), B = at(ids[k]);
          nodes.push(A.map((v, c) => v + (B[c] - v) * t));
        }
      }
      const base = count, m = nodes.length, poly = [];
      for (let i = 0; i < m; i++) {
        P.push(...nodes[i]); poly.push(base + i);
        const end = (i === 0 && (s.pinEnds === 'both' || s.pinEnds === 'first')) || (i === m - 1 && (s.pinEnds === 'both' || s.pinEnds === 'last'));
        pinned.push(end || (pinA && src2 && pinA[src2[i]] > 0.5) ? 1 : 0);
        extra.push(massA && src2 ? Math.max(massA[src2[i]], 0) : 0);
        if (i > 0) { links.push(base + i - 1, base + i); rest.push(Math.hypot(...nodes[i].map((v, c) => v - nodes[i - 1][c])) * (1 + s.slack)); }
      }
      polys.push(poly); count += m;
    }
    if (!count) ctx.fail('missing_geometry', 'cables needs polylines (two or more points each); the input has none.', { hint: "Draw them with g.line(...) or g.generate(...) returning polys with closed: false." });
    // node masses: half of each neighbouring segment's cable, plus any mass attribute
    const mass = new Float64Array(count);
    for (let k = 0; k < rest.length; k++) { const h = rest[k] * s.massPerMeter / 2; mass[links[k * 2]] += h; mass[links[k * 2 + 1]] += h; }
    const invMass = Float32Array.from({ length: count }, (_, i) => pinned[i] ? 0 : 1 / (mass[i] + extra[i]));
    const sim = createCables({ P: Float32Array.from(P), invMass, links: Int32Array.from(links), rest: Float32Array.from(rest), compliance: s.compliance, damping: s.damping, drag: s.drag, gravity: s.gravity, iterations: s.iterations });
    const wind = s.drag > 0 ? (s.gust > 0 ? (x, y, z, t) => { const k = 1 + s.gust * perlin3(x * 0.15 + t * s.gustFreq, y * 0.15, z * 0.15, s.seed); return s.wind.map(v => v * k); } : s.wind) : null;
    // (steps, every and the frames it records: counted with the nodes, above)
    const frames = every ? [Float32Array.from(sim.P)] : [], times = every ? [0] : [];
    for (let k = 1; k <= steps; k++) {
      sim.step(1 / s.fps, s.substeps, wind, (k - 1) / s.fps);
      if (every && k % every === 0) { frames.push(Float32Array.from(sim.P)); times.push(k / s.fps); }
    }
    const g = Geometry.fromPositions(Float32Array.from(sim.P));
    g.points.set('v', 'f32', 3, Float32Array.from(sim.V));
    g.points.set('pin', 'f32', 1, Float32Array.from(pinned));
    g.setPolys(polys, false);
    if (every) { const data = new Float32Array(frames.length * count * 3); frames.forEach((f, i) => data.set(f, i * count * 3)); g.frames = { fps: s.bakeFps, times: Float32Array.from(times), attribs: new Map([['P', { size: 3, data }]]) }; }
    let maxSpeed = 0; for (let i = 0; i < count; i++) maxSpeed = Math.max(maxSpeed, Math.hypot(sim.V[i * 3], sim.V[i * 3 + 1], sim.V[i * 3 + 2]));
    g.detail.cables = { cables: polys.length, nodes: count, seconds: steps / s.fps, maxSpeed: +maxSpeed.toPrecision(4), maxStretch: +sim.maxStretch().toPrecision(4) };
    return g;
  },
};

export default [cables];
