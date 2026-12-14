// Corals and other branching growth: L-systems (a string rewritten by rules, drawn by a turtle) and coral colonies grown by
// form (space colonisation with a form's rules: staghorn branching, bushy cauliflower, tables, fans across the current, whips,
// crusts creeping over rock). Both make the same graph colonize makes (points with parent), so treeskeleton and sweep turn
// them into wood or coral.
import { Geometry } from '../geo/geometry.js';
import { fail } from '../errors.js';
import { codeHelpers } from './code.js';
import { GEO_LIMITS, nodeMemory, overLimit, plannedFits, workCounter } from '../geo/limits.js';
import trees from './trees.js';

const [colonize, treeskeleton] = trees;
const norm = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const rot = (v, axis, a) => {   // Rodrigues
  const c = Math.cos(a), s = Math.sin(a), k = axis, d = k[0] * v[0] + k[1] * v[1] + k[2] * v[2], x = cross(k, v);
  return [0, 1, 2].map(i => v[i] * c + x[i] * s + k[i] * d * (1 - c));
};

// rewrite the axiom by the rules (deterministic strings, or [[chance, string], ...] chosen by the seed)
export function expand(axiom, rules, iterations, seed = 0, maxLength = 2e6) {
  const { randf } = codeHelpers(seed);
  let s = axiom, n = 0;
  for (let it = 0; it < iterations; it++) {
    let out = '';
    for (const ch of s) {
      const r = rules[ch];
      if (r === undefined) out += ch;
      else if (typeof r === 'string') out += r;
      else {
        let x = randf(n++ * 0.6180339 + it * 7.31), pick = r[r.length - 1][1];
        for (const [p, str] of r) { if (x < p) { pick = str; break; } x -= p; }
        out += pick;
      }
      // (every symbol written counts, a deterministic rule's and a symbol with none as much as a chosen one)
      if (out.length > maxLength) fail('too_big', `The L-system grew past ${maxLength} symbols at iteration ${it + 1}.`, { hint: 'Fewer iterations, or rules that grow more slowly.' });
    }
    s = out;
  }
  return s;
}

// draw a string with a turtle: F a step with a node, f a step without, + - yaw, & ^ pitch, \ / roll, | turn round, [ ] push
// and pop; tropism bends the heading up each step and lowest keeps it from pointing further down than that (its y). Returns
// the graph: P, parent (each F's node grew from the last node drawn), order (bracket depth).
export function turtle(str, { angle = 25, step = 0.1, stepScale = 1, angleJitter = 0, tropism = 0, seed = 0, origin = [0, 0, 0], heading = [0, 1, 0], lowest = -1 } = {}) {
  const { randf } = codeHelpers(seed), rad = angle * Math.PI / 180, jit = angleJitter * Math.PI / 180;
  const P = [origin.slice()], parent = [-1], order = [0];
  let H = norm(heading), L = norm(Math.abs(H[1]) > 0.9 ? [1, 0, 0] : cross([0, 1, 0], H)), Uv = cross(H, L);
  let pos = origin.slice(), node = 0, depth = 0, k = 0;
  const stack = [];
  const turn = (axis, a) => { const j = jit ? (randf(k++ * 1.37 + 0.5) - 0.5) * 2 * jit : 0; H = norm(rot(H, axis, a + j)); L = norm(rot(L, axis, a + j)); Uv = norm(cross(H, L)); };
  for (const ch of str) {
    switch (ch) {
      case 'F': case 'f': {
        if (tropism || H[1] < lowest) { H = norm([H[0], Math.max(H[1] + tropism, lowest), H[2]]); L = norm(cross(Uv, H)); Uv = norm(cross(H, L)); }
        const len = step * Math.pow(stepScale, depth);
        pos = pos.map((v, c) => v + H[c] * len);
        if (ch === 'F') { P.push(pos.slice()); parent.push(node); order.push(depth); node = P.length - 1; }
        break;
      }
      case '+': turn(Uv, rad); break;
      case '-': turn(Uv, -rad); break;
      case '&': turn(L, rad); break;
      case '^': turn(L, -rad); break;
      case '\\': turn(H, rad); break;
      case '/': turn(H, -rad); break;
      case '|': turn(Uv, Math.PI); break;
      case '[': stack.push([pos.slice(), H, L, Uv, node, depth]); depth++; break;
      case ']': { const t = stack.pop(); if (!t) fail('setting_type', 'The L-system string closes a bracket it never opened.'); [pos, H, L, Uv, node, depth] = t; break; }
      default: break;
    }
  }
  return { P, parent, order };
}

// the most choices one rule may have: each symbol it rewrites looks through them, every iteration (64 at 2 million symbols
// and 40 iterations is some seconds; a list of a million made every symbol a million looks)
const MAX_CHOICES = 64;
const checkRules = (v, key, op, node) => {
  const out = {};
  for (const [k, r] of Object.entries(v)) {
    if (k.length !== 1) fail('setting_type', `L-system rules are keyed by single symbols, got '${k}'.`, { node, op: op.name });
    if (typeof r === 'string') { out[k] = r; continue; }
    if (!Array.isArray(r) || !r.every(e => Array.isArray(e) && e.length === 2 && typeof e[0] === 'number' && typeof e[1] === 'string')) fail('setting_type', `Rule '${k}' must be a string or [[chance, string], ...].`, { node, op: op.name });
    if (r.length > MAX_CHOICES) fail('setting_range', `Rule '${k}' has ${r.length} choices, more than the ${MAX_CHOICES} a rule may have.`, { node, op: op.name, hint: 'Fewer choices: join the rare ones.' });
    out[k] = r.map(e => e.slice());
  }
  return out;
};
const graphGeo = ({ P, parent, order }, extra = {}) => {
  const g = Geometry.fromPositions(Float32Array.from(P.flat()));
  g.points.set('parent', 'i32', 1, Int32Array.from(parent)); g.points.set('order', 'i32', 1, Int32Array.from(order));
  g.points.set('age', 'i32', 1, Int32Array.from(P.map((_, i) => (i === 0 ? 0 : 1))));
  const segs = []; for (let i = 1; i < P.length; i++) segs.push([parent[i], i]);
  if (segs.length) g.setPolys(segs, false);
  Object.assign(g.detail, extra);
  return g;
};

const lsystem = {
  name: 'lsystem', version: 1, category: 'grow',
  summary: 'An L-system: an axiom rewritten by rules (stochastic ones chosen by the seed) and drawn by a turtle (F step, + - yaw, & ^ pitch, \\ / roll, [ ] branch). Outputs the graph colonize makes (points with parent and order) for treeskeleton: sea whips, weeds, ferns, branching corals by rule.',
  inputs: { min: 0, max: 0 },
  settings: {
    axiom: { type: 'string', default: 'F' },
    rules: { type: 'object', default: {}, check: checkRules, doc: "Per symbol: a string, or [[chance, string], ...] (chances summing to 1): { F: 'F[+F]F[-F]F' }." },
    iterations: { type: 'int', default: 3, min: 0, max: 40 },
    angle: { type: 'number', default: 25, doc: 'Degrees per turn symbol.' },
    angleJitter: { type: 'number', default: 0, min: 0, doc: 'Random degrees added to each turn (by the seed).' },
    step: { type: 'number', default: 0.1, min: 1e-5, doc: 'Length of F (m).' },
    stepScale: { type: 'number', default: 1, min: 0.01, doc: 'Each bracket level multiplies the step by this.' },
    tropism: { type: 'number', default: 0, doc: 'Bend toward +y per step (negative: droop).' },
    seed: { type: 'int', default: 0 },
  },
  reads: [], writes: ['points: P, parent, order, age', 'detail.lsystem'],
  example: "g.lsystem('whip', { axiom: 'A', rules: { A: [[0.85, 'F/A'], [0.15, 'F[&&A]/A']] }, iterations: 20, angle: 22, step: 0.04, tropism: 0.15 })",
  cook(ctx, _, s) {
    const str = expand(s.axiom, s.rules, s.iterations, s.seed);
    const t = turtle(str, s);
    return graphGeo(t, { lsystem: { symbols: str.length, nodes: t.P.length, branches: (str.match(/\[/g) ?? []).length } });
  },
};

// ---- coral colonies by form
const FORMS = ['branching', 'bushy', 'tabular', 'fan', 'whip', 'encrusting'];
function formOf(form, S, seed, dens, current, patchy = 0) {
  const { randf } = codeHelpers(seed), r = i => randf(i * 0.7548777 + seed * 0.13);
  const pts = [], add = p => pts.push(p);
  // (a trunk of three points, or the six a table's stalk has)
  const trunk = (h, n = 3) => { const P = [], parent = []; for (let i = 0; i < n; i++) { P.push([0, h * i / (n - 1), 0]); parent.push(i - 1); } return { P, parent }; };
  let start = trunk(S * 0.04), grow = {}, skel = {};
  if (form === 'branching') {
    // staghorn: long round branches radiating up and out from a short base, forking rarely
    for (let i = 0; i < 700 * dens; i++) { const u = r(i) * 2 - 1, a = r(i + 0.5) * 6.283, rr = Math.pow(r(i + 0.25), 0.3), c = Math.sqrt(1 - u * u); const y = (0.55 + 0.5 * Math.abs(u)) * S * rr; add([Math.cos(a) * c * rr * 0.65 * S, Math.max(y, 0.08 * S), Math.sin(a) * c * rr * 0.65 * S]); }
    grow = { step: 0.02 * S, influence: 0.35 * S, reach: 0.05 * S, iterations: 260, wander: 0.04, inertia: 2.2, tropism: 0.12, maxKids: 2, forkGap: 9, forkAngle: 38, budChance: 0.25 };
    skel = { baseRadius: 0.03 * S, tipRadius: 0.011 * S, minExponent: 2.6, maxExponent: 4, segmentGain: 0.004 };
  } else if (form === 'bushy') {
    // cauliflower: a ball of short stubby branches forking often
    for (let i = 0; i < 1400 * dens; i++) { const u = r(i) * 2 - 1, a = r(i + 0.5) * 6.283, rr = Math.cbrt(r(i + 0.25)) * 0.48 * S, c = Math.sqrt(1 - u * u); add([Math.cos(a) * c * rr, 0.5 * S + u * rr * 0.9, Math.sin(a) * c * rr]); }
    grow = { step: 0.014 * S, influence: 0.12 * S, reach: 0.025 * S, iterations: 140, wander: 0.2, inertia: 0.5, tropism: 0.35, maxKids: 3, forkGap: 2, forkAngle: 32, budChance: 0.8 };
    skel = { baseRadius: 0.06 * S, tipRadius: 0.012 * S, minExponent: 2, maxExponent: 3 };
  } else if (form === 'tabular') {
    // a table: a stalk, then a plate of fine branchlets spreading level from its top
    const h = 0.32 * S;
    start = trunk(h, 6);
    for (let i = 0; i < 2200 * dens; i++) { const a = r(i) * 6.283, rr = Math.sqrt(r(i + 0.5)) * S; add([Math.cos(a) * rr, h + 0.02 * S + r(i + 0.25) * 0.05 * S + 0.04 * S * rr / S, Math.sin(a) * rr]); }
    grow = { step: 0.016 * S, influence: 0.14 * S, reach: 0.028 * S, iterations: 160, wander: 0.15, inertia: 0.6, tropism: 0, maxKids: 3, forkGap: 1, forkAngle: 26, budChance: 0.85, flatten: h - 0.02 * S, flattenStrength: 0.92 };
    skel = { baseRadius: 0.06 * S, tipRadius: 0.0045 * S, minExponent: 2, maxExponent: 3, trunkNodes: 6 };
  } else if (form === 'fan') {
    // a sea fan: a short stalk, then a mesh of fine branches filling a fan held across the current
    const n = norm(current), side = norm(cross([0, 1, 0], n)), { noise } = codeHelpers(seed + 17);
    // (patchy: the attraction thinned in patches, so the net is denser in some parts of the fan than others, as a fan's mesh is)
    for (let i = 0, k = 0; k < 2000 * dens && i < 8000 * dens; i++) {
      const a = (r(i) - 0.5) * 2.5, rr = Math.sqrt(0.01 + 0.99 * r(i + 0.5)) * S; const x = Math.sin(a) * rr * 0.85, y = 0.06 * S + Math.cos(a) * rr * 0.95;
      if (patchy > 0 && r(i + 0.125) > 1 - patchy + patchy * Math.min(1, Math.max(0, (noise(x / S * 2.2, y / S * 2.2, 0.5) - 0.5) * 3 + 0.5))) continue;
      add([side[0] * x, y, side[2] * x]); k++;
    }
    grow = { step: 0.012 * S, influence: 0.2 * S, reach: 0.02 * S, iterations: 220, wander: 0.18, inertia: 0.55, tropism: 0.25, maxKids: 2, forkGap: 2, forkAngle: 30, budChance: 0.7, plane: n, planar: 1 };
    skel = { baseRadius: 0.012 * S, tipRadius: 0.0022 * S, minExponent: 2, maxExponent: 3 };
  } else if (form === 'encrusting') {
    // a crust: points round the root spread over the surface (put on it by colonize's surface growth)
    for (let i = 0; i < 1500 * dens; i++) { const a = r(i) * 6.283, rr = Math.sqrt(r(i + 0.5)) * S; add([Math.cos(a) * rr, (r(i + 0.25) - 0.5) * 0.3 * S, Math.sin(a) * rr]); }
    grow = { step: 0.02 * S, influence: 0.16 * S, reach: 0.035 * S, iterations: 140, wander: 0.25, inertia: 0.5, tropism: 0, maxKids: 3, forkGap: 1, forkAngle: 40, budChance: 0.8 };
    skel = { baseRadius: 0.02 * S, tipRadius: 0.008 * S, minExponent: 2, maxExponent: 3 };
    start = { P: [[0, 0, 0], [0.01 * S, 0, 0]], parent: [-1, 0] };
  }
  return { start, attract: pts, grow, skel };
}

const coral = {
  name: 'coral', version: 1, category: 'grow',
  summary: "A coral colony (or a gorgonian, a sea whip) grown by its form: 'branching' (staghorn: round branches radiating up and out, forking rarely), 'bushy' (cauliflower: short stubby branches forking often), 'tabular' (a stalk and a level plate of fine branchlets), 'fan' (a mesh of fine branches in the plane across the current), 'whip' (long stems, an L-system), 'encrusting' (creeping over rock: needs an sdf input). Outputs branch curves with pscale for sweep, or the grown graph.",
  inputs: { min: 0, max: 2, doc: 'Optional root points (one colony each, attribute seed if present; default one at the origin), then (for encrusting) a volume field from sdf.' },
  settings: {
    form: { type: 'enum', values: FORMS, default: 'branching' },
    size: { type: 'number', default: 0.6, min: 0.01, doc: 'Height (branching, bushy, fan, whip) or radius (tabular, encrusting) in metres.' },
    density: { type: 'number', default: 1, min: 0.05, max: 8, doc: 'How many attraction points (more: denser growth).' },
    current: { type: 'vec3', default: [1, 0, 0], doc: "The current's direction: a fan grows across it." },
    output: { type: 'enum', values: ['curves', 'graph'], default: 'curves' },
    lattice: { type: 'number', default: 0, min: 0, max: 1, doc: "A fan's branches fused where they come close, into a net (0 none, 1 many): short bridging branches between neighbours, as a sea fan's mesh is. Curves only." },
    patchy: { type: 'number', default: 0, min: 0, max: 1, doc: "A fan's growth thinned in patches (0 even, 1 strongly patchy): its net denser in some parts than others." },
    seed: { type: 'int', default: 0 },
  },
  reads: ['root points: P, seed?', 'volume field sdf (encrusting)'], writes: ['curves: polylines with pscale, arc, path, order (or graph: P, parent, order)', 'prim colony', 'detail.coral'],
  example: "g.coral('fan', { form: 'fan', size: 1.2, current: [1, 0, 0.3], seed: 4 })",
  pitfalls: ["Sweep the curves with few sides (4 to 6): a fan has thousands of fine branches.", "'encrusting' needs the rock as an sdf (second input) and roots on its surface."],
  cook(ctx, [roots, solid], s) {
    if (s.form === 'encrusting' && !solid) ctx.fail('missing_input', "An encrusting coral needs the rock it grows over: give an sdf volume as the second input.");
    // (the roots' places, a list of three numbers a root, on the node's account)
    const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'coral');
    let R = [[0, 0, 0]];
    if (roots?.pointCount) { const m = roots.pointCount; mem.reserve(6 * m, "the roots' places (three numbers each)"); R = mem.alloc(Array, m, "the roots' places"); for (let i = 0; i < m; i++) R[i] = [roots.P[i * 3], roots.P[i * 3 + 1], roots.P[i * 3 + 2]]; }
    const seeds = roots?.points.has('seed') ? roots.points.data('seed') : null;
    const parts = [], held = { points: 0, prims: 0, vertices: 0, values: 0 };
    // (the colonies grown by colonize, counted as each starts against the budget one colonize run has: its attraction points
    // over its iterations, the most its live attraction points can sum to, so that many roots cannot make a cook run for hours)
    const grown = workCounter(ctx.limits, 'colonize', { where: 'coral', product: 'attraction points over the iterations of its colonies', ask: 'Fewer roots, or a lower density' });
    R.forEach((at, q) => {
      const seed = s.seed * 1000 + (seeds ? Math.round(seeds[q]) : q);
      let g, skel = { baseRadius: 0.012 * s.size, tipRadius: 0.004 * s.size, minExponent: 2, maxExponent: 3 };
      if (s.form === 'branching') {
        // staghorn: round branches from a few at the base, growing out and up, forking now and then at a wide angle
        const str = expand('[&&A]////[&&A]////[&A]', { A: [[0.86, 'F/A'], [0.14, 'F[&&+A]\\A']] }, 18, seed);
        const t = turtle(str, { angle: 28, angleJitter: 10, step: s.size / 15, tropism: 0.16, seed, origin: at, lowest: 0.15 });
        g = graphGeo(t);
        skel = { baseRadius: 0.032 * s.size, tipRadius: 0.012 * s.size, minExponent: 3, maxExponent: 5, segmentGain: 0.002 };
      } else if (s.form === 'whip') {
        const str = expand('X', { X: [[0.6, 'F[&&+B]/X'], [0.4, 'F/X']], B: [[0.88, 'F\\B'], [0.12, 'F[&B]B']] }, 26, seed);
        const t = turtle(str, { angle: 18, angleJitter: 9, step: s.size / 26, tropism: 0.12, seed, origin: at, lowest: 0.3 });
        g = graphGeo(t);
      } else {
        const f = formOf(s.form, s.size, seed, s.density, s.current, s.patchy);
        grown.add(f.attract.length * f.grow.iterations);
        const start = graphGeo({ P: f.start.P.map(p => p.map((v, c) => v + at[c])), parent: f.start.parent, order: f.start.P.map(() => 0) });
        start.points.set('age', 'i32', 1, new Int32Array(f.start.P.length));
        const attract = Geometry.fromPositions(Float32Array.from(f.attract.flatMap(p => p.map((v, c) => v + at[c]))));
        g = colonize.cook(ctx, [start, attract, s.form === 'encrusting' ? solid : undefined], { ...defaults(colonize), ...f.grow, seed: seed % 100000 });
        skel = f.skel;
      }
      if (s.output === 'curves') {
        g = treeskeleton.cook(ctx, [g], { ...defaults(treeskeleton), minBranchRadius: 0, segmentPerRadius: 3, minSegment: 0.005 * s.size, maxSegment: 0.04 * s.size, smoothIterations: 2, collarMinRadius: 1, ...skel });
        if (s.lattice > 0 && s.form === 'fan') g = latticed(g, s.lattice, s.size, seed, mem);
      }
      g.prims.set('colony', 'f32', 1, new Float32Array(g.primCount).fill(q));
      // (each colony is held to the node's limits as it is made; the colonies so far with this one, merged into one output, are
      // held to them before it is kept)
      held.points += g.pointCount; held.prims += g.primCount; held.vertices += g.vertCount;
      for (const t of [g.points, g.prims]) for (const a of t.map.values()) held.values += a.data.length;
      plannedFits(ctx.limits, held, `coral (${q + 1} of ${R.length} colonies, merged)`);
      parts.push(g);
    });
    const out = parts.length === 1 ? parts[0] : merge(parts);
    const P = out.P; let ymin = Infinity, ymax = -Infinity, xmin = Infinity, xmax = -Infinity, zmin = Infinity, zmax = -Infinity;
    for (let i = 0; i < out.pointCount; i++) { ymin = Math.min(ymin, P[i * 3 + 1]); ymax = Math.max(ymax, P[i * 3 + 1]); xmin = Math.min(xmin, P[i * 3]); xmax = Math.max(xmax, P[i * 3]); zmin = Math.min(zmin, P[i * 3 + 2]); zmax = Math.max(zmax, P[i * 3 + 2]); }
    out.detail.coral = { form: s.form, colonies: R.length, points: out.pointCount, branches: out.primCount, height: ymax - ymin, width: Math.max(xmax - xmin, zmax - zmin), bridges: out.detail.lattice?.bridges ?? 0 };
    return out;
  },
};
// a fan's net: where two branches come within reach of each other (and do not already meet), a short bridge fuses them, as
// a sea fan's branches anastomose; share: how many of the chances are taken. The bridges are curves like the branches (prim
// attribute bridge 1), their points copying the nearer branch point's attributes, thinner than either branch.
export function latticed(g, share, S, seed, mem = nodeMemory(undefined, 'latticed')) {
  const { randf } = codeHelpers(seed + 101), n = g.pointCount, P = g.P, reach = 0.045 * S, minGap = 0.008 * S;
  const primOf = mem.alloc(Int32Array, n, "the points' branches").fill(-1), ends = [];
  for (let p = 0; p < g.primCount; p++) { const a = g.primStart[p], b = g.primStart[p + 1]; for (let v = a; v < b; v++) primOf[g.vertPoint[v]] = p; ends.push([g.vertPoint[a], g.vertPoint[b - 1]]); }
  // (branches that meet at a fork are already joined: no bridge between them)
  const touching = (p, q) => { const [a0, a1] = ends[p], [b0, b1] = ends[q]; const same = (i, j) => Math.hypot(P[i * 3] - P[j * 3], P[i * 3 + 1] - P[j * 3 + 1], P[i * 3 + 2] - P[j * 3 + 2]) < minGap; return same(a0, b0) || same(a0, b1) || same(a1, b0) || same(a1, b1); };
  const cell = reach, key = (x, y, z) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`, grid = new Map();
  for (let i = 0; i < n; i++) { const k = key(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i); }
  const rad = g.points.has('pscale') ? g.points.data('pscale') : null, done = new Set(), bridges = [];
  for (let i = 0; i < n; i += 2) {
    if (randf(i * 0.37 + 0.11) > share * 0.35) continue;
    const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2], cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    let best = -1, bd = reach;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) for (const j of grid.get(`${cx + dx},${cy + dy},${cz + dz}`) ?? []) {
      if (primOf[j] === primOf[i] || primOf[j] < 0) continue;
      const d = Math.hypot(P[j * 3] - x, P[j * 3 + 1] - y, P[j * 3 + 2] - z); if (d < bd && d > minGap) { bd = d; best = j; }
    }
    if (best < 0) continue;
    const pa = primOf[i], pb = primOf[best], pk = pa < pb ? `${pa},${pb}` : `${pb},${pa}`;
    if (done.has(pk) || touching(pa, pb)) continue;
    done.add(pk); bridges.push([i, best]);
  }
  if (!bridges.length) return g;
  // the bridges: three points each, the middle bowed a little, every point attribute copied from the nearer end
  const names = g.points.names().filter(a => a !== 'P'), BP = [], polys = [], attrs = Object.fromEntries(names.map(a => [a, []]));
  bridges.forEach(([i, j], k) => {
    const a = [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]], b = [P[j * 3], P[j * 3 + 1], P[j * 3 + 2]], bow = (randf(k + 0.7) - 0.5) * 0.25;
    const m = [0, 1, 2].map(c => (a[c] + b[c]) / 2 + (c === 1 ? bow * Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) : 0));
    const base = n + BP.length / 3; BP.push(...a, ...m, ...b); polys.push([base, base + 1, base + 2]);
    for (const [q, from] of [[0, i], [1, i], [2, j]]) for (const nm of names) { const at = g.points.get(nm), sz = at.size; for (let c = 0; c < sz; c++) attrs[nm].push(nm === 'pscale' ? Math.min(rad?.[i] ?? 0, rad?.[j] ?? 0) * 0.85 : at.data[from * sz + c]); }
  });
  const br = Geometry.fromPositions(Float32Array.from(BP));
  for (const nm of names) { const at = g.points.get(nm), C = { f32: Float32Array, i32: Int32Array, u32: Uint32Array }; br.points.set(nm, at.type, at.size, C[at.type].from(attrs[nm])); }
  const bpolys = polys.map(p => p.map(v => v - n)); br.setPolys(bpolys, false);
  for (const nm of g.prims.names()) { const at = g.prims.get(nm), C = { f32: Float32Array, i32: Int32Array, u32: Uint32Array }; br.prims.set(nm, at.type, at.size, new C[at.type](bridges.length * at.size)); }
  if (!g.prims.has('bridge')) g.prims.set('bridge', 'f32', 1, new Float32Array(g.primCount));
  br.prims.set('bridge', 'f32', 1, new Float32Array(bridges.length).fill(1));
  const out = merge([g, br]); out.detail = { ...g.detail, lattice: { bridges: bridges.length } };
  return out;
}

function defaults(op) { const d = {}; for (const [k, v] of Object.entries(op.settings)) if (v.default !== undefined && typeof v.default !== 'function') d[k] = structuredClone(v.default); return d; }
function merge(parts) {
  let np = 0; const P = [], polys = [], attrs = new Map(), prims = new Map();
  // (element by element: a part of more than some 65,000 points is more than one call's arguments)
  const add = (to, from) => { for (let k = 0; k < from.length; k++) to.push(from[k]); };
  for (const g of parts) {
    add(P, g.P);
    for (let p = 0; p < g.primCount; p++) { const a = g.primStart[p], b = g.primStart[p + 1], poly = []; for (let v = a; v < b; v++) poly.push(g.vertPoint[v] + np); polys.push(poly); }
    for (const n of g.points.names()) if (n !== 'P') { const a = g.points.get(n); if (!attrs.has(n)) attrs.set(n, { type: a.type, size: a.size, data: [] }); add(attrs.get(n).data, a.data); }
    for (const n of g.prims.names()) { const a = g.prims.get(n); if (!prims.has(n)) prims.set(n, { type: a.type, size: a.size, data: [] }); add(prims.get(n).data, a.data); }
    np += g.pointCount;
  }
  const out = Geometry.fromPositions(Float32Array.from(P));
  out.setPolys(polys, false);
  const C = { f32: Float32Array, i32: Int32Array, u32: Uint32Array };
  for (const [n, a] of attrs) out.points.set(n, a.type, a.size, C[a.type].from(a.data));
  for (const [n, a] of prims) out.prims.set(n, a.type, a.size, C[a.type].from(a.data));
  return out;
}

// ---- polyps along branches
// the most places along the branches polyps are tried at (each makes a few or none: a fan's two faces, a whip's ring)
const POLYPS_MAX_PLACES = GEO_LIMITS.iterations / 4;
const polyps = {
  name: 'polyps', version: 1, category: 'grow',
  summary: "The polyps of a gorgonian, a sea whip or a soft coral: points along branch curves (coral's or any polylines with pscale or radius), each on the branch's surface with the direction it stands out (N), its size, where along its branch (along) and the branch's radius there. A fan's on its two faces (across the plane it grows in), a whip's all round, a soft coral's in bundles at its twigs' tips (tips). In a random order (a page can draw the first n for fewer), for instancing a polyp (eight tentacles) or as a pattern.",
  inputs: { min: 1, max: 1, doc: 'Branch curves: polylines, their points with pscale (or radius).' },
  settings: {
    spacing: { type: 'number', default: 0.006, min: 1e-4, doc: 'Metres between polyps along and round a branch.' },
    faces: { type: 'enum', values: ['round', 'plane'], default: 'round', doc: "round: all round each branch; plane: on the two faces of a fan (out across the plane it grows in; the plane's normal from the curves themselves)." },
    tips: { type: 'number', default: 0, min: 0, max: 1, doc: 'Only on the outer share of each branch (0: all along): a soft coral\'s polyps crowd at its twigs\' ends.' },
    size: { type: 'number', default: 0.004, min: 1e-5, doc: 'A polyp\'s span when open (m).' },
    sizeJitter: { type: 'number', default: 0.3, min: 0, max: 1 },
    maxRadius: { type: 'number', default: 1e9, min: 0, doc: 'No polyps on branches thicker than this (m): the bare trunk of a fan.' },
    shuffle: { type: 'bool', default: true, doc: 'In a random order (a page drawing the first n gets an even thinning).' },
    seed: { type: 'int', default: 0 },
  },
  reads: ['curves: P, pscale or radius'], writes: ['points: P, N, size, along, radius, curve', 'detail.polyps: count, length, normal (plane)'],
  example: "g.polyps('fan_polyps', g.coral('fan', { form: 'fan', size: 1 }), { faces: 'plane', spacing: 0.008, size: 0.004 })",
  pitfalls: ['Polyps are tiny: a page draws them only near the camera (the first n of the shuffled list), and lets the branch shader suggest them further off.'],
  cook(ctx, [src], s) {
    const { randf } = codeHelpers(s.seed), P = src.P, rad = src.points.has('pscale') ? src.points.data('pscale') : src.points.has('radius') ? src.points.data('radius') : null;
    // (a fan's plane: the curves' points' least-spread direction, from their covariance by power iteration on its inverse... a
    // simple stand-in: the normal of the plane through the spread of points, from the cross of their two longest extents)
    let pn = [0, 0, 1];
    if (s.faces === 'plane') {
      const n = src.pointCount, c = [0, 0, 0]; for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) c[k] += P[i * 3 + k] / n;
      const M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]; for (let i = 0; i < n; i++) { const d = [0, 1, 2].map(k => P[i * 3 + k] - c[k]); for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) M[a][b] += d[a] * d[b]; }
      // (the smallest eigenvector: power iteration on (trace I - M))
      const tr = M[0][0] + M[1][1] + M[2][2]; let v = [0.3, 0.2, 0.9];
      for (let it = 0; it < 60; it++) { const w = [0, 1, 2].map(a => tr * v[a] - (M[a][0] * v[0] + M[a][1] * v[1] + M[a][2] * v[2])); v = norm(w); }
      pn = v;
    }
    // (the branches walked twice: counting the polyps first, the places along them and then the polyps held to the node's
    // limits, then making them; the same steps and draws each time)
    // (every curve's points and lengths along it, kept in plain arrays while the polyps are placed: two numbers a corner)
    (ctx.alloc ? ctx : nodeMemory(ctx.limits, 'polyps')).reserve(4 * src.vertCount, `the curves' points and lengths along them (plain arrays, ${src.vertCount} corners)`);
    const curves = [];
    for (let p = 0; p < src.primCount; p++) {
      const ids = Array.from(src.vertPoint.subarray(src.primStart[p], src.primStart[p + 1]));
      if (ids.length < 2) { curves.push(null); continue; }
      const pt = i => [P[ids[i] * 3], P[ids[i] * 3 + 1], P[ids[i] * 3 + 2]], lens = [0];
      for (let i = 1; i < ids.length; i++) { const a = pt(i - 1), b = pt(i); lens.push(lens[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])); }
      curves.push({ ids, pt, lens });
    }
    const places = curves.reduce((t, c) => { const L = c?.lens[c.lens.length - 1]; return t + (L > 0 && Number.isFinite(L) ? Math.ceil(L / s.spacing) + 1 : 0); }, 0);
    if (!(places <= POLYPS_MAX_PLACES)) overLimit(`polyps: ${places} places along the branches at a spacing of ${s.spacing} m, more than ${POLYPS_MAX_PLACES}`, 'A larger spacing, or shorter branches.');
    const out = { P: [], N: [], size: [], along: [], radius: [], curve: [] };
    let total = 0, k = 0, count = 0;
    // (each polyp: P, N, size, along, radius, curve; counting stops as soon as there are more than the node may have)
    const lim = ctx.limits ?? GEO_LIMITS, most = Math.min(lim.points, lim.values / 10);
    const walk = make => {
      total = 0; k = 0; count = 0;
      for (let p = 0; p < src.primCount; p++) {
        if (!curves[p]) continue;
        const { ids, pt, lens } = curves[p], L = lens[lens.length - 1]; total += L; if (L <= 0) continue;
        let j = 0;
        for (let d = s.spacing * randf(p + 0.5); d < L; d += s.spacing) {
          const along = d / L; if (s.tips > 0 && along < 1 - s.tips) continue;
          while (j + 1 < lens.length - 1 && lens[j + 1] < d) j++;
          const u = (d - lens[j]) / Math.max(lens[j + 1] - lens[j], 1e-9), a = pt(j), b = pt(j + 1), q = a.map((v, c) => v + (b[c] - v) * u);
          const r = rad ? rad[ids[j]] + (rad[ids[j + 1]] - rad[ids[j]]) * u : 0; if (r > s.maxRadius) continue;
          // (round the branch: as many as fit its girth at the spacing, each step turned; on a fan's faces: one each side)
          const m = s.faces === 'plane' ? 2 : Math.max(1, Math.round(2 * Math.PI * Math.max(r, s.spacing / 6) / s.spacing));
          // (counting: how many, not their directions: a thick branch at a fine spacing has billions round it)
          if (!make) { if (m >= 1) count += m; if (count > most) plannedFits(lim, { points: count, values: count * 10 }, `polyps (${count} polyps or more)`); continue; }
          const t = norm([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
          let dirs = [];
          const e1 = norm(Math.abs(t[1]) < 0.9 ? cross(t, [0, 1, 0]) : cross(t, [1, 0, 0])), e2 = cross(t, e1);
          if (s.faces === 'plane') { let f = norm([pn[0] - t[0] * (pn[0] * t[0] + pn[1] * t[1] + pn[2] * t[2]), pn[1] - t[1] * (pn[0] * t[0] + pn[1] * t[1] + pn[2] * t[2]), pn[2] - t[2] * (pn[0] * t[0] + pn[1] * t[1] + pn[2] * t[2])]); for (const sg of [1, -1]) { const tw = (randf(k++ * 0.71) - 0.5) * 1.1; dirs.push(rot(f.map(v => v * sg), t, tw)); } }
          else { const ph = randf(k++ * 0.53) * 6.283; for (let i = 0; i < m; i++) { const ang = ph + i / m * 6.283; dirs.push([0, 1, 2].map(c => e1[c] * Math.cos(ang) + e2[c] * Math.sin(ang))); } }
          for (const nv of dirs) {
            out.P.push(q[0] + nv[0] * r, q[1] + nv[1] * r, q[2] + nv[2] * r); out.N.push(...nv);
            out.size.push(s.size * (1 + (randf(k++ * 0.29) - 0.5) * 2 * s.sizeJitter)); out.along.push(along); out.radius.push(r); out.curve.push(p);
          }
        }
      }
    };
    walk(false);
    walk(true);
    let n = out.size.length;
    const order = (ctx.alloc ? ctx : nodeMemory(ctx.limits, 'polyps')).alloc(Array, n, "the polyps' order"); for (let i = 0; i < n; i++) order[i] = i;
    if (s.shuffle) for (let i = n - 1; i > 0; i--) { const j = Math.floor(randf(i * 1.618 + 0.3) * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    const g = Geometry.fromPositions(Float32Array.from(order.flatMap(i => [out.P[i * 3], out.P[i * 3 + 1], out.P[i * 3 + 2]])));
    g.points.set('N', 'f32', 3, Float32Array.from(order.flatMap(i => [out.N[i * 3], out.N[i * 3 + 1], out.N[i * 3 + 2]])));
    for (const a of ['size', 'along', 'radius']) g.points.set(a, 'f32', 1, Float32Array.from(order.map(i => out[a][i])));
    g.points.set('curve', 'i32', 1, Int32Array.from(order.map(i => out.curve[i])));
    g.detail.polyps = { count: n, length: total, ...(s.faces === 'plane' ? { normal: pn } : {}) };
    return g;
  },
};

export default [lsystem, coral, polyps];
