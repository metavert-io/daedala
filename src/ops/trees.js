// Trees: growth by space colonisation, and the skeleton that turns a grown graph into sized branch curves.
import { Geometry } from '../geo/geometry.js';
import { codeHelpers } from './code.js';
import { GEO_LIMITS, nodeMemory, overLimit, plannedFits, plannedWork, workCounter } from '../geo/limits.js';

// A hash grid of points for "nearest within a radius" queries.
class PointGrid {
  constructor(h) { this.h = h; this.cells = new Map(); }
  key(i, j, k) { return (i * 73856093) ^ (j * 19349663) ^ (k * 83492791); }
  add(id, x, y, z) {
    const k = this.key(Math.floor(x / this.h), Math.floor(y / this.h), Math.floor(z / this.h));
    let c = this.cells.get(k); if (!c) this.cells.set(k, c = []); c.push(id, x, y, z);
  }
  // the nearest point within r (Infinity: none), or -1
  nearest(x, y, z, r) {
    const h = this.h, ci = Math.floor(x / h), cj = Math.floor(y / h), ck = Math.floor(z / h), R = Math.ceil(r / h);
    let best = r * r, bi = -1;
    for (let ring = 0; ring <= R; ring++) {
      for (let i = ci - ring; i <= ci + ring; i++) for (let j = cj - ring; j <= cj + ring; j++) for (let k = ck - ring; k <= ck + ring; k++) {
        if (Math.max(Math.abs(i - ci), Math.abs(j - cj), Math.abs(k - ck)) !== ring) continue;   // this ring's shell only
        const c = this.cells.get(this.key(i, j, k)); if (!c) continue;
        for (let m = 0; m < c.length; m += 4) { const dx = c[m + 1] - x, dy = c[m + 2] - y, dz = c[m + 3] - z, d = dx * dx + dy * dy + dz * dz; if (d <= best) { best = d; bi = c[m]; } }
      }
      if (bi >= 0 && Math.sqrt(best) <= ring * h) break;   // shells further out are at least ring * h away
    }
    return bi;
  }
}

const norm = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

const colonize = {
  name: 'colonize', version: 2, category: 'grow',
  summary: 'Grow a branching structure by space colonisation (Runions et al. 2007): attraction points pull on the nearest growing node, which grows one step toward them; points that wood reaches are removed. Branching follows rules for wood: one continuation and few side shoots per node, side shoots spaced along a branch and leaving at a real angle; a slow curl-noise wander, tropism and inertia bend the limbs.',
  inputs: { min: 2, max: 3, doc: 'The starting graph (points with an i32 or f32 attribute parent: the index of the point each grew from, -1 for the root; parents before children), then the attraction points, then (for surface) a volume field from sdf to grow along.' },
  settings: {
    step: { type: 'number', default: 0.06, min: 1e-4, doc: 'Length of each new segment (m).' },
    influence: { type: 'number', default: 1.15, min: 0, doc: 'An attraction point pulls on the nearest growing node within this distance.' },
    reach: { type: 'number', default: 0.11, min: 0, doc: 'An attraction point is used up once any wood comes this close.' },
    iterations: { type: 'int', default: 110, min: 0, max: 100000 },
    wander: { type: 'number', default: 0.3, min: 0, doc: 'How much a slow curl-noise field bends growth.' },
    wanderFreq: { type: 'number', default: 0.8, min: 0 },
    inertia: { type: 'number', default: 0.6, min: 0, doc: 'How much a growing tip keeps its direction (keeps limbs from kinking).' },
    tropism: { type: 'number', default: 0.05, doc: 'Upward pull on growth (negative: drooping).' },
    maxKids: { type: 'int', default: 2, min: 1, max: 8, doc: 'Shoots per node: its continuation plus side shoots.' },
    forkGap: { type: 'int', max: 10000, default: 3, min: 0, doc: 'Nodes between forks along a branch (fewer on higher-order branches).' },
    forkAngle: { type: 'number', default: 38, min: 0, max: 90, doc: 'Smallest angle between a side shoot and the shoot already there (degrees).' },
    budChance: { type: 'number', default: 0.6, min: 0, max: 1, doc: 'Share of nodes with a bud that can later throw a side shoot.' },
    seed: { type: 'int', default: 0 },
    // growth forms (corals, fans, vines)
    plane: { type: 'vec3', default: [0, 0, 0], doc: "Hold growth in the plane through the root with this normal (a sea fan across the current: the current's direction); [0, 0, 0]: none." },
    planar: { type: 'number', default: 1, min: 0, max: 1, doc: 'How strictly growth keeps to the plane (1: exactly).' },
    flatten: { type: 'number', default: 0, min: 0, doc: 'Above this height over the root growth turns level (a table coral\'s plate); 0: never.' },
    flattenStrength: { type: 'number', default: 0.9, min: 0, max: 1 },
    surfaceOffset: { type: 'number', default: 0.02, doc: 'With a third input (an sdf volume): each new node is put this far off its surface (m), growth turned along it (encrusting corals, ivy).' },
  },
  reads: ['graph: P, parent', 'attractors: P', 'volume field sdf (third input, for surface growth)'], writes: ['P', 'parent (i32)', 'order (i32: 0 trunk and its continuations, +1 per side shoot)', 'age (i32: iteration grown)', 'detail.colonize'],
  example: "g.colonize('grown', [trunk, crownPoints], { step: 0.06, influence: 1.15, reach: 0.11, iterations: 110 })",
  pitfalls: ['The attraction points shape the crown: fill the volume you want leaves in.', 'More iterations than the crown needs do nothing once every point is reached.'],
  cook(ctx, [graph, attract, surf], s) {
    if (!graph.points.has('parent')) ctx.fail('missing_attribute', "colonize needs the starting graph's parent attribute (the index each point grew from, -1 for the root).");
    const { curl, randf } = codeHelpers(s.seed), rnd = (x, seed) => codeHelpers(seed).randf(x);
    const n0 = graph.pointCount, P = [], parent = [], dir = [], kids = [], ppt = [], kpt = [], kiddir = [], ord = [], bud = [], age = [], open = [];
    const gp = graph.points.data('parent');
    for (let i = 0; i < n0; i++) {
      P.push([graph.P[i * 3], graph.P[i * 3 + 1], graph.P[i * 3 + 2]]);
      const p = Math.round(gp[i]);
      if (p >= i) ctx.fail('setting_range', `Point ${i} has parent ${p}: parents must come before their children.`);
      parent.push(p);
    }
    // (each point's children, in one pass: parents come before their children, so each list is in order, its first the
    // lowest-numbered child)
    const cmem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'colonize');
    cmem.reserve(2 * n0, "the starting graph's children (a list a point, one entry a child)");
    const children = cmem.alloc(Array, n0, "the starting graph's children"); for (let i = 0; i < n0; i++) children[i] = [];
    for (let j = 0; j < n0; j++) if (parent[j] >= 0) children[parent[j]].push(j);
    for (let i = 0; i < n0; i++) {
      dir.push(parent[i] >= 0 ? norm([0, 1, 2].map(c => P[i][c] - P[parent[i]][c])) : [0, 1, 0]);
      const ch = children[i];
      kids.push(ch.length); ppt.push(parent[i]); kpt.push(ch.length ? ch[0] : -1);
      kiddir.push(ch.length ? norm([0, 1, 2].map(c => P[ch[0]][c] - P[i][c])) : dir[i]);
      ord.push(0); bud.push(randf(i * 7.31 + 3.0) < s.budChance ? 1 : 0); age.push(0); open.push(ch.length <= 1);
    }
    // growth forms: a plane through the root, a level above which it flattens, a surface (an sdf) it creeps along
    const root = P[0].slice(), pn = Math.hypot(...s.plane) > 0 ? norm(s.plane) : null;
    let sdfAt = null, sdfN = null;
    if (surf) {
      const f = [...surf.fields.values()].find(q => q.kind === 'volume' && q.layers.has('sdf'));
      if (!f) ctx.fail('missing_layer', "colonize's third input has no volume field with an sdf layer.", { hint: 'Make one with g.sdf(...).' });
      const [nx, ny, nz] = f.dims, d = f.layer('sdf'), o = f.origin, h = f.dx;
      sdfAt = (x, y, z) => {
        const fx = Math.min(Math.max((x - o[0]) / h - 0.5, 0), nx - 1.001), fy = Math.min(Math.max((y - o[1]) / h - 0.5, 0), ny - 1.001), fz = Math.min(Math.max((z - o[2]) / h - 0.5, 0), nz - 1.001);
        const i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz), tx = fx - i, ty = fy - j, tz = fz - k, at = (a, b, c) => d[Math.min(i + a, nx - 1) + nx * (Math.min(j + b, ny - 1) + ny * Math.min(k + c, nz - 1))];
        const l = (b, c) => at(0, b, c) * (1 - tx) + at(1, b, c) * tx;
        return (l(0, 0) * (1 - ty) + l(1, 0) * ty) * (1 - tz) + (l(0, 1) * (1 - ty) + l(1, 1) * ty) * tz;
      };
      sdfN = (x, y, z) => { const e = h * 0.5; return norm([sdfAt(x + e, y, z) - sdfAt(x - e, y, z), sdfAt(x, y + e, z) - sdfAt(x, y - e, z), sdfAt(x, y, z + e) - sdfAt(x, y, z - e)]); };
    }
    const shape = (p, d) => {
      // the direction: into the plane, level above the flattening height, along the surface
      if (pn) { const a = d[0] * pn[0] + d[1] * pn[1] + d[2] * pn[2]; d = norm(d.map((v, c) => v - pn[c] * a * s.planar)); }
      if (s.flatten > 0 && p[1] - root[1] > s.flatten) d = norm([d[0], d[1] * (1 - s.flattenStrength), d[2]]);
      if (sdfN) { const n = sdfN(...p), a = d[0] * n[0] + d[1] * n[1] + d[2] * n[2]; d = norm(d.map((v, c) => v - n[c] * a)); }
      return d;
    };
    const place = q => {
      if (pn) { const a = (q[0] - root[0]) * pn[0] + (q[1] - root[1]) * pn[1] + (q[2] - root[2]) * pn[2]; q = q.map((v, c) => v - pn[c] * a * s.planar); }
      if (sdfAt) { for (let it = 0; it < 3; it++) { const g = sdfAt(...q) - s.surfaceOffset, n = sdfN(...q); q = q.map((v, c) => v - n[c] * g); } }
      return q;
    };
    const A = [], alive = [];
    for (let a = 0; a < attract.pointCount; a++) { A.push([attract.P[a * 3], attract.P[a * 3 + 1], attract.P[a * 3 + 2]]); alive.push(true); }
    let live = A.length;
    const D = s.step, cosMin = Math.cos(s.forkAngle * Math.PI / 180), off = [s.seed * 3.1, s.seed * 1.7, s.seed * 5.3];
    const spaced = (k, gap) => {
      let a = ppt[k];
      for (let i = 0; i < gap && a >= 0; i++) { if (kids[a] > 1) return false; a = ppt[a]; }
      a = kpt[k];
      for (let i = 0; i < gap && a >= 0; i++) { if (kids[a] > 1) return false; a = kpt[a]; }
      return true;
    };
    let iter = 0, grewLast = 0;
    // (the graph grows in plain arrays, each growing node adding at most one an iteration: every new node is held to the
    // node's limits (its P, parent, order and age, and a segment back to its parent) and to the builder's as it is added,
    // so many iterations at a tiny step stop at once, not when memory runs out)
    const lim = ctx.limits ?? GEO_LIMITS, roots = parent.filter(p => !(p >= 0)).length;
    const most = Math.min(lim.points, lim.values / 6, lim.prims + roots, lim.vertices / 2 + roots, GEO_LIMITS.builder);
    const tooMany = n => {
      plannedFits(lim, { points: n, values: 6 * n, prims: n - roots, vertices: 2 * (n - roots) }, `colonize (${n} nodes by iteration ${iter + 1})`);
      overLimit(`colonize: ${n} nodes by iteration ${iter + 1}, more than GEO_LIMITS.builder (${GEO_LIMITS.builder})`, 'Fewer iterations, a longer step, or fewer attraction points.');
    };
    // (the work, counted as it grows: each iteration looks at every live attraction point and every node, held to its
    // budget before the iteration starts; the same input stops at the same count on any machine)
    const work = workCounter(ctx.limits, 'colonize', { where: 'colonize', product: 'live attraction points and nodes, summed over its iterations', ask: 'Fewer iterations, fewer attraction points, or a longer step' });
    for (; iter < s.iterations; iter++) {
      work.add(live + P.length);
      const n = P.length, all = new PointGrid(Math.max(s.reach, D) * 2), opens = new PointGrid(Math.max(s.influence / 4, D * 2));
      for (let k = 0; k < n; k++) { all.add(k, ...P[k]); if (open[k]) opens.add(k, ...P[k]); }
      // every attraction point is used up once wood comes close; until then it pulls on the nearest node that can still grow
      const sum = new Map(), liveBefore = live;
      for (let a = 0; a < A.length; a++) {
        if (!alive[a]) continue;
        if (all.nearest(...A[a], s.reach) >= 0) { alive[a] = false; live--; continue; }
        const k = opens.nearest(...A[a], s.influence);
        if (k < 0) continue;
        const v = norm([0, 1, 2].map(c => A[a][c] - P[k][c])), e = sum.get(k);
        if (e) { e[0] += v[0]; e[1] += v[1]; e[2] += v[2]; } else sum.set(k, v.slice());
      }
      let grew = 0;
      const was = n;
      for (let k = 0; k < was; k++) {
        if (!open[k] || !sum.has(k)) continue;
        const nk = kids[k];
        if (nk >= s.maxKids) continue;
        if (nk >= 1 && !spaced(k, Math.max(1, s.forkGap - ord[k]))) continue;
        const p = P[k], w = curl(p[0] * s.wanderFreq + off[0], p[1] * s.wanderFreq + off[1], p[2] * s.wanderFreq + off[2]);
        let d = norm(sum.get(k));
        if (nk === 0) d = norm([0, 1, 2].map(c => d[c] + w[c] * s.wander + dir[k][c] * s.inertia + (c === 1 ? s.tropism : 0)));
        else {
          const cd = kiddir[k];
          d = norm([0, 1, 2].map(c => d[c] + w[c] * s.wander * 0.5 + (c === 1 ? s.tropism : 0)));
          const al = d[0] * cd[0] + d[1] * cd[1] + d[2] * cd[2];
          if (al > cosMin) {   // too close to the shoot already there: swing it out to the fork angle
            let perp = [0, 1, 2].map(c => d[c] - cd[c] * al);
            if (Math.hypot(...perp) < 0.05) { const sg = randf(k + 0.5) < 0.5 ? 1 : -1; perp = [-cd[2] * sg, 0, cd[0] * sg]; }   // cd x up
            perp = norm(perp);
            const sn = Math.sqrt(1 - cosMin * cosMin);
            d = norm([0, 1, 2].map(c => cd[c] * cosMin + perp[c] * sn));
          }
        }
        d = shape(p, d);
        const q = place([0, 1, 2].map(c => p[c] + d[c] * D));
        if (all.nearest(...q, D * 0.55) >= 0) continue;   // something already grew there
        if (P.length + 1 > most) tooMany(P.length + 1);
        const id = P.length;
        P.push(q); parent.push(k); dir.push(d); age.push(iter + 1); ppt.push(k); kpt.push(-1); kids.push(0); kiddir.push(d);
        ord.push(ord[k] + (nk > 0 ? 1 : 0)); bud.push(rnd(id * 7.31 + s.seed * 1.3, 0) < s.budChance ? 1 : 0); open.push(true);
        kids[k] = nk + 1;
        if (nk === 0) { kiddir[k] = d; kpt[k] = id; }
        grew++;
      }
      // who may grow next: tips, and nodes with a live bud far enough from other forks
      let opened = false;
      for (let k = 0; k < was; k++) {
        const nk = kids[k];
        let ok = nk === 0;
        if (nk >= 1 && nk < s.maxKids && bud[k] === 1) ok = spaced(k, Math.max(1, s.forkGap - ord[k]));
        if (open[k] !== ok) opened = true;
        open[k] = ok;
      }
      grewLast = grew;
      // an iteration that grew nothing, used up no attraction point and left the same nodes free to grow left everything as
      // it found it: every later one would do exactly the same, so the growth is what it is now (iterations: those run)
      if (!grew && live === liveBefore && !opened) { iter++; break; }
    }
    const n = P.length, g = Geometry.fromPositions(Float32Array.from(P.flat()));
    g.points.set('parent', 'i32', 1, Int32Array.from(parent));
    g.points.set('order', 'i32', 1, Int32Array.from(ord));
    g.points.set('age', 'i32', 1, Int32Array.from(age));
    // one segment per node back to its parent, to see the growth
    const segs = []; for (let i = 0; i < n; i++) if (parent[i] >= 0) segs.push([parent[i], i]);
    g.setPolys(segs, false);
    g.detail.colonize = { nodes: n, grown: n - n0, attractors: A.length, attractorsLeft: alive.filter(Boolean).length, iterations: iter, asked: s.iterations, grewLastIteration: grewLast };
    return g;
  },
};

const treeskeleton = {
  name: 'treeskeleton', version: 2, category: 'grow',
  summary: "Turn a grown graph (points with parent) into wood: radii by the pipe model (da Vinci's rule, solved so the trunk has the given radius), a flared foot, smoothed limbs, tips sagging under their weight, and branch curves from each fork to its tip with collars where limbs leave. Output 'curves' for sweeping into bark, or 'graph' for the sized nodes (where leaves go).",
  inputs: { min: 1, max: 1, doc: 'A graph: points with parent (from colonize).' },
  settings: {
    output: { type: 'enum', values: ['curves', 'graph'], default: 'curves' },
    baseRadius: { type: 'number', required: true, min: 1e-5, doc: 'Trunk radius at the root (m).' },
    trunkNodes: { type: 'int', max: 1 << 24, default: -1, min: -1, doc: 'The first nodes are the drawn trunk: smoothed less and never sagged. -1: the nodes colonize started from (age 0).' },
    tipRadius: { type: 'number', default: 0.0016, min: 1e-6 },
    segmentGain: { type: 'number', default: 0.02, min: 0, doc: 'Pipe area added per segment, so long limbs taper.' },
    minExponent: { type: 'number', default: 1.7, min: 1 }, maxExponent: { type: 'number', default: 3.0, min: 1 },
    rootFlare: { type: 'number', default: 0.5, min: 0 }, flareHeight: { type: 'number', default: 0.25, min: 1e-4 },
    smoothIterations: { type: 'int', default: 4, min: 0, max: 1000 },
    twigSmooth: { type: 'number', default: 0.22, min: 0, max: 1, doc: 'How much thin wood is smoothed (thick wood 0.5).' },
    sag: { type: 'number', default: 0, min: 0, doc: 'How far the thinnest tips sag (m).' },
    sagRadius: { type: 'number', default: 0.01, min: 1e-6, doc: 'Wood thinner than this sags.' },
    minBranchRadius: { type: 'number', default: 0.0025, min: 0, doc: 'Branches thinner than this get no curve (leave them to leaf sprays).' },
    segmentPerRadius: { type: 'number', default: 5, min: 0 }, minSegment: { type: 'number', default: 0.1, min: 0 }, maxSegment: { type: 'number', default: 0.22, min: 0 },
    collar: { type: 'number', default: 1.75, min: 1, doc: 'How swollen a limb is where it leaves its parent.' },
    collarMinRadius: { type: 'number', default: 0.007, min: 0 },
  },
  reads: ['P', 'parent'], writes: ["curves: polylines with pscale, arc, path, order, height (and the input's other number attributes, per point); prim order, radius, branch", "graph: P, pscale, path, order, nchild, mainc, parent (and the input's other number attributes)"],
  example: "g.treeskeleton('wood_curves', grown, { baseRadius: 0.115, trunkNodes: 40, sag: 0.1 })",
  cook(ctx, [src], s) {
    if (!src.points.has('parent')) ctx.fail('missing_attribute', 'treeskeleton needs a parent attribute (from colonize).');
    // (its smoothing, every pass over every node, before anything is made: WORK_LIMITS.treeskeleton)
    plannedWork(ctx.limits, 'treeskeleton', s.smoothIterations * src.pointCount, { where: 'treeskeleton', product: `node moves (${s.smoothIterations} smoothing passes over ${src.pointCount} nodes)`, ask: 'Fewer smoothIterations, or a skeleton of fewer nodes' });
    const n = src.pointCount, pa = src.points.data('parent'), parent = Int32Array.from(pa, v => Math.round(v));
    // (its working arrays on the node's account: the points' places as lists of three numbers, and a smoothing pass's copy)
    const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'treeskeleton');
    mem.reserve(12 * n, "the points' places (three numbers each, and a smoothing pass's copy)");
    let P = mem.alloc(Array, n, "the points' places"); for (let i = 0; i < n; i++) P[i] = [src.P[i * 3], src.P[i * 3 + 1], src.P[i * 3 + 2]];
    for (let i = 0; i < n; i++) if (parent[i] >= i) ctx.fail('setting_range', `Point ${i} has parent ${parent[i]}: parents must come before their children.`);
    let trunkNodes = s.trunkNodes;
    if (trunkNodes < 0) { trunkNodes = 0; if (src.points.has('age')) { const ag = src.points.data('age'); while (trunkNodes < n && ag[trunkNodes] === 0) trunkNodes++; } }
    const smooth = (a, b, x) => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };
    const lerp = (a, b, t) => a + (b - a) * t, dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    // the pipe model from the tips down: r_parent^e = sum r_child^e (plus a little per segment); e solved for the trunk's girth
    const area = mem.alloc(Float64Array, n, "the pipe model's areas"), nchild = new Int32Array(n);
    for (let i = n - 1; i >= 0; i--) {
      if (nchild[i] === 0) area[i] = 1;
      area[i] += s.segmentGain;
      if (parent[i] >= 0) { area[parent[i]] += area[i]; nchild[parent[i]] += 1; }
    }
    const e = Math.min(Math.max(Math.log(area[0]) / Math.log(s.baseRadius / s.tipRadius), s.minExponent), s.maxExponent);
    const r0 = s.tipRadius * area[0] ** (1 / e), fix = s.baseRadius / r0, rad = mem.alloc(Float64Array, n, 'the radii');
    for (let i = 0; i < n; i++) { const r = s.tipRadius * area[i] ** (1 / e); rad[i] = r * (1 + (fix - 1) * (r - s.tipRadius) / (r0 - s.tipRadius || 1)); }
    for (let i = 0; i < n; i++) { const h = P[i][1] - P[0][1]; rad[i] *= 1 + s.rootFlare * Math.exp(-h / s.flareHeight) * (rad[i] / rad[0]); }   // the foot flares
    // main child = the thickest; the branch curve continues through it
    const mainc = new Int32Array(n).fill(-1);
    for (let i = 1; i < n; i++) { const p = parent[i]; if (p >= 0 && (mainc[p] < 0 || area[i] > area[mainc[p]])) mainc[p] = i; }
    for (let it = 0; it < s.smoothIterations; it++) {
      const Q = P.map(q => q.slice());
      for (let i = 1; i < n; i++) {
        if (mainc[i] < 0 || parent[i] < 0) continue;
        const k = i < trunkNodes ? 0.15 : lerp(s.twigSmooth, 0.5, smooth(2, 40, area[i]));   // twigs keep their small kinks
        for (let c = 0; c < 3; c++) Q[i][c] = lerp(P[i][c], (P[parent[i]][c] + P[mainc[i]][c]) / 2, k);
      }
      P = Q;
    }
    const path = mem.alloc(Float64Array, n, 'the path lengths'), order = new Int32Array(n);
    for (let i = 1; i < n; i++) { const p = parent[i]; if (p < 0) continue; path[i] = path[p] + dist(P[i], P[p]); order[i] = order[p] + (mainc[p] === i ? 0 : 1); }
    if (s.sag > 0) for (let i = trunkNodes; i < n; i++) { const t = Math.min(Math.max(1 - rad[i] / s.sagRadius, 0), 1); P[i][1] -= s.sag * t * t; }

    // the input's other point attributes (conifer's dead, branch, whorl...) travel along: per node on the graph, per curve point
    const carry = [...src.points.map.values()].filter(a => a.size === 1 && a.type !== 'str' && !['P', 'parent', 'order', 'age', 'pscale', 'path', 'mainc', 'nchild', 'arc', 'height'].includes(a.name));
    if (s.output === 'graph') {
      const g = Geometry.fromPositions(Float32Array.from(P.flat()));
      for (const a of carry) g.points.set(a.name, a.type, 1, a.data.slice());
      g.points.set('pscale', 'f32', 1, Float32Array.from(rad)); g.points.set('path', 'f32', 1, Float32Array.from(path));
      g.points.set('order', 'i32', 1, order); g.points.set('nchild', 'i32', 1, nchild); g.points.set('mainc', 'i32', 1, mainc); g.points.set('parent', 'i32', 1, parent);
      g.detail.skeleton = { exponent: +e.toFixed(4), tips: +area[0].toFixed(2), nodes: n, maxPath: +Math.max(...path).toFixed(4), maxOrder: Math.max(...order) };
      return g;
    }
    // branch curves: one polyline from each fork to its tip, through the main children
    const pts = [], attrs = { pscale: [], arc: [], path: [], order: [], height: [], ...Object.fromEntries(carry.map(a => [a.name, []])) }, polys = [], prim = { order: [], radius: [], branch: [] };
    for (let i = 0; i < n; i++) {
      if (i > 0 && parent[i] >= 0 && mainc[parent[i]] === i) continue;   // not the start of a branch
      if (rad[i] < s.minBranchRadius && i > 0) continue;                 // the finest twigs belong to the leaf sprays
      const chain = [];
      if (i > 0 && parent[i] >= 0) chain.push(parent[i]);
      for (let k = i; k >= 0; k = mainc[k]) chain.push(k);
      if (chain.length < 2) continue;
      const mine = [];
      let lastP = P[chain[0]], arc = 0, keepd = 0;
      for (let j = 0; j < chain.length; j++) {
        const c = chain[j];
        let r = rad[c];
        if (i > 0 && rad[i] > s.collarMinRadius) {   // a collar: the limb leaves its parent swollen and narrows over two nodes
          if (j === 0) r = Math.min(rad[chain[1]] * s.collar, rad[c] * 0.95);
          else if (j === 1) r = rad[c] * (1 + (s.collar - 1) * 0.45);
          else if (j === 2) r = rad[c] * (1 + (s.collar - 1) * 0.15);
        } else if (j === 0 && i > 0) r = Math.min(rad[chain[1]] * 1.15, rad[c]);
        if (r < s.minBranchRadius && j > 1) break;
        if (mainc[c] < 0) r *= 0.45;   // a twig ends in a point, not a cut
        const step = dist(P[c], lastP); arc += step; keepd += step; lastP = P[c];
        const last = j === chain.length - 1;
        if (j > 0 && !last && keepd < Math.min(Math.max(r * s.segmentPerRadius, s.minSegment), s.maxSegment)) continue;
        keepd = 0;
        mine.push(pts.length / 3); pts.push(...P[c]);
        attrs.pscale.push(r); attrs.arc.push(arc); attrs.path.push(path[c]); attrs.order.push(order[i]); attrs.height.push(P[c][1] - P[0][1]);
        for (const a of carry) attrs[a.name].push(a.data[c]);
      }
      if (mine.length < 2) { const drop = mine.length; pts.length -= drop * 3; for (const a of Object.values(attrs)) a.length -= drop; continue; }
      polys.push(mine); prim.order.push(order[i]); prim.radius.push(rad[i]); prim.branch.push(i);
    }
    const g = Geometry.fromPositions(Float32Array.from(pts));
    for (const [k, v] of Object.entries(attrs)) g.points.set(k, 'f32', 1, Float32Array.from(v));
    g.setPolys(polys, false);
    g.prims.set('order', 'f32', 1, Float32Array.from(prim.order)); g.prims.set('radius', 'f32', 1, Float32Array.from(prim.radius)); g.prims.set('branch', 'f32', 1, Float32Array.from(prim.branch));
    g.detail.skeleton = { exponent: +e.toFixed(4), tips: +area[0].toFixed(2), nodes: n, curves: polys.length, maxPath: +Math.max(...path).toFixed(4), maxOrder: Math.max(...order) };
    return g;
  },
};

export default [colonize, treeskeleton];
