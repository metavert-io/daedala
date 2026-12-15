// lightning: a cloud-to-ground bolt whose path is chosen by the electric field (src/solvers/lightning.js): a stepped leader
// grown by the dielectric breakdown model over a height field, struck by the electrogeometric model's upward leader from the
// ground or from tall grounded objects (snags, the tallest trees, masts), refined into channels a few metres a segment.
import { Geometry } from '../geo/geometry.js';
import { pickField, sampler } from './code.js';
import { createLightning, strikeDistance } from '../solvers/lightning.js';
import { GEO_LIMITS, nodeMemory, plannedFits, workCounter } from '../geo/limits.js';

// What one bolt holds while it is solved, buffer by buffer, in values (src/solvers/lightning.js createLightning and its
// grower, for a lattice of nx x ny x nz sites): the potential (Float64) and kind (a byte) of every site and the ground per
// column; the leader's sites, at most one a step and at most its maxSteps (40 ny + 4000) steps: five plain arrays and a map
// entry each, fourteen values a site at 8 bytes an element; the candidates next to them, at most 26 a site and at most every
// site of the lattice: their typed arrays, which double as they grow, and a map entry, twenty values each; and the tree the
// bolt is assembled from, a node a site grown (and the two ends): twenty values in typed arrays, its children's lists, order
// and branches in plain arrays, and a branch's positions smoothed (with their copies), at most about ninety values a node.
// (The points the bolt is refined into are counted by the solver as it makes them, held to what the node may still have.)
function boltBuffers(nx, ny, nz) {
  const sites = nx * ny * nz, steps = 40 * ny + 4000;
  return [[2 * sites, 'potential'], [sites / 4, "sites' kinds"], [nx * nz, 'ground'], [14 * steps, "leader's sites"], [20 * Math.min(sites, 26 * steps), "leader's candidates"], [96 * (Math.min(sites, steps + 2) + 2), 'tree (assembled from its sites)']];
}

const lightning = {
  name: 'lightning', version: 1, category: 'simulate',
  summary: "A cloud-to-ground lightning bolt over a height field, its path chosen by the electric field: the stepped leader grows by the dielectric breakdown model (each step a site next to the channel breaks down, with probability ~ E^eta where the field is strong), and tall grounded objects in the second input send up connecting leaders when it comes within the striking distance (10 I^0.65 m), so they take most of the strikes near them. Outputs the channels as polylines (one per branch) with width (1 on the main channel), main, order and the leader's arrival time; detail.lightning has the strike point and object, the main channel's length and the flash's timing.",
  inputs: { min: 1, max: 2, doc: "A height field (its 'height' layer is the ground), then optional points standing for grounded objects: P their base, and top (world y of the tip) or height (above P), radius optional." },
  settings: {
    field: { type: 'string', default: '', doc: 'Which field is the ground (default: the only one).' },
    cloudHeight: { type: 'number', default: 600, doc: 'World y of the cloud base (m), where the leader sets out.' },
    center: { type: 'vec2', default: [0, 0], doc: 'x, z under the middle of the charge region.' },
    radius: { type: 'number', default: 100, min: 0, doc: 'The leader sets out somewhere within this distance (m) of center.' },
    extent: { type: 'number', default: 0, min: 0, doc: 'Half the width (m) of the box the potential is solved in, round center; 0: radius + 150. Clipped to the field.' },
    cell: { type: 'number', default: 4, min: 0.25, doc: 'Lattice cell (m) of the potential and the leader steps. The time goes as the cube of 1 / cell.' },
    eta: { type: 'number', default: 2.5, min: 0.1, max: 10, doc: 'How strongly growth follows the field (probability ~ E^eta): 1 a dense bush, higher fewer branches.' },
    threshold: { type: 'number', default: 0.85, min: 0, max: 0.99, doc: 'Sites whose field is below this share of the strongest do not break down: lower, more branches (and time); higher, a bare channel.' },
    current: { type: 'number', default: 30, min: 1, max: 300, doc: 'Peak current of the first return stroke (kA; median about 30). Sets the striking distance, 10 I^0.65 m (91 m at 30 kA).' },
    segment: { type: 'number', default: 3, min: 0.1, doc: 'About how long (m) the output segments are.' },
    count: { type: 'int', default: 1, min: 1, max: 64, doc: 'How many bolts (seeds seed, seed + 1, ...): each its own flash; detail.lightning counts where they struck.' },
    seed: { type: 'int', default: 0 },
  },
  reads: ['field: height', 'points (second input): P, top? or height?, radius?'],
  writes: ['polylines: P, width, main (i32), order (i32), parent (i32), branch (i32), time (ms), bolt (i32); prim main, order, bolt', 'detail.lightning'],
  example: "g.lightning('bolt', [hills, snags], { cloudHeight: 700, center: [0, 0], radius: 120, current: 30, seed: 4 })",
  pitfalls: [
    'Pass the tall objects (snags, the tallest trees, masts) as conductors, not every tree: each is held at the ground\'s potential on the lattice and checked against the striking distance every step.',
    'A bolt is solved in a box: center +- extent across and from the lowest ground to the cloud base. At 4 m cells a 400 m x 400 m x 1 km box takes about 50 to 150 ms a bolt; halving cell costs about eight times as much.',
    'Strikes land within about a sixth of the cloud height of where the leader set out (it wanders); an object takes the strikes whose leaders come within its striking distance first.',
    'The output is geometry: draw it as lines, or sweep it with width as the radius scale. time is when the stepped leader reached each point; detail.lightning.timing has the return stroke and the flash\'s later strokes.',
  ],
  cook(ctx, [terrain, objects], s) {
    const [, f] = pickField(ctx, terrain, s.field);
    if (f.kind !== 'height' || !f.layers.has('height')) ctx.fail('missing_layer', "lightning needs a height field with a 'height' layer for the ground.", { hint: `Layers here: ${[...f.layers.keys()].join(', ')}.` });
    const [nx, nz] = f.dims, dx = f.dx, [ox, , oz] = f.origin;
    // the box: round center, inside the field's cell centres
    const fx0 = ox + dx / 2, fx1 = ox + (nx - 0.5) * dx, fz0 = oz + dx / 2, fz1 = oz + (nz - 0.5) * dx;
    const half = s.extent || s.radius + 150, [cx, cz] = s.center;
    const x0 = Math.max(fx0, cx - half), x1 = Math.min(fx1, cx + half), z0 = Math.max(fz0, cz - half), z1 = Math.min(fz1, cz + half);
    if (!(x1 - x0 >= 4 * s.cell && z1 - z0 >= 4 * s.cell)) ctx.fail('setting_range', `The box round center (${cx}, ${cz}) and the field overlap by ${Math.max(0, x1 - x0).toFixed(1)} x ${Math.max(0, z1 - z0).toFixed(1)} m: at least 4 cells (${4 * s.cell} m) are needed each way.`, { hint: 'Put center over the field, or make the field larger.' });
    const height = f.layer('height'), at = sampler(f, ctx);
    const groundAt = (x, z) => at(Math.min(fx1, Math.max(fx0, x)), Math.min(fz1, Math.max(fz0, z)))(height);
    let low = Infinity, high = -Infinity;
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
      const x = ox + (i + 0.5) * dx, z = oz + (k + 0.5) * dx;
      if (x < x0 - dx || x > x1 + dx || z < z0 - dx || z > z1 + dx) continue;
      const v = height[k * nx + i]; if (v < low) low = v; if (v > high) high = v;
    }
    if (!(s.cloudHeight >= high + 4 * s.cell)) ctx.fail('setting_range', `cloudHeight ${s.cloudHeight} is not above the ground in the box (up to ${high.toFixed(1)}) by 4 cells.`, { hint: `Use at least ${(high + 4 * s.cell).toFixed(0)}; cloud bases are usually 500 to 2000 m up.` });
    const y0 = Math.floor((low - s.cell) / s.cell) * s.cell;
    const cells = Math.ceil((x1 - x0) / s.cell + 1) * Math.ceil((z1 - z0) / s.cell + 1) * Math.ceil((s.cloudHeight - y0) / s.cell + 1);
    if (cells > 32e6) ctx.fail('too_big', `The box would have ${(cells / 1e6).toFixed(1)} million cells.`, { hint: 'Use a larger cell, a smaller extent or a lower cloudHeight.' });
    // what a bolt holds while it is solved (one at a time), on the solver's lattice, before the first is made
    const lattice = [x1 - x0, s.cloudHeight - y0, z1 - z0].map(d => Math.floor(d / s.cell + 1e-9) + 1);
    for (const [v, what] of boltBuffers(...lattice)) ctx.reserve(v, `a bolt's ${what} (a lattice of ${lattice.join(' x ')} sites)`);

    // grounded objects
    const conductors = [];
    if (objects && objects.pointCount) {
      const has = n => objects.points.has(n), A = n => objects.points.data(n), P = objects.P;
      if (!has('top') && !has('height')) ctx.fail('missing_attribute', "The objects need a point attribute 'top' (world y of the tip) or 'height' (above the point).", { hint: `Point attributes: ${objects.points.names().join(', ')}.` });
      const top = has('top') ? A('top') : null, hgt = has('height') ? A('height') : null, rad = has('radius') ? A('radius') : null;
      for (let i = 0; i < objects.pointCount; i++) {
        const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2], t = top ? top[i] : y + hgt[i];
        if (x < x0 + s.cell || x > x1 - s.cell || z < z0 + s.cell || z > z1 - s.cell) continue;   // outside the box: never struck
        if (!(t > y)) ctx.fail('setting_range', `Object ${i} has its top (${t}) at or below its base (${y}).`);
        if (t >= s.cloudHeight - 2 * s.cell) ctx.fail('setting_range', `Object ${i} reaches ${t.toFixed(1)}, within 2 cells of the cloud base.`);
        conductors.push({ x, z, y0: y, top: t, radius: rad ? rad[i] : 0.3, index: i });
      }
    }

    const P = [], width = [], main = [], order = [], parent = [], branch = [], time = [], bolt = [], polys = [], pMain = [], pOrder = [], pBolt = [];
    const strikes = [], struck = (ctx.alloc ? ctx : nodeMemory(ctx.limits, 'lightning')).alloc(Array, objects ? objects.pointCount : 0, "the objects' strikes").fill(0);
    let first = null, branches = 0;
    // (each bolt's points, ten numbers each, at most what the node may still have: the solver stops before one more is made)
    const L = ctx.limits ?? GEO_LIMITS, most = Math.min(L.points, Math.floor(L.values / 10));
    // (the bolts' work, counted as it goes, every bolt on one count: the lattice's sites as each is set up, every site each
    // relaxation passes over, and every candidate and site each leader step looks at (the solver counts each pass before it
    // runs): a step looks at all the candidates its leaders have, so the work grows as the square of the steps)
    const work = workCounter(ctx.limits, 'lightning', { where: 'lightning', product: `site visits (lattices of ${lattice.join(' x ')} sites, ${s.count} bolts)`, ask: 'A coarser cell, a smaller extent or a lower cloudHeight, a higher threshold, or fewer bolts' });
    for (let b = 0; b < s.count; b++) {
      let r;
      try {
        r = createLightning({ cloud: { y: s.cloudHeight, center: s.center, radius: s.radius }, groundAt, conductors, bounds: { min: [x0, y0, z0], max: [x1, s.cloudHeight, z1] }, cell: s.cell, eta: s.eta, threshold: s.threshold, current: s.current, segment: s.segment, seed: s.seed + b, most: most - P.length / 3, mem: ctx, work });
      } catch (e) { if (e?.code) throw e; ctx.fail('lightning_failed', e.message); }
      const base = P.length / 3, n = r.points.length / 3, cn = r.strike.conductor >= 0 ? conductors[r.strike.conductor].index : -1;
      // (the bolts' points so far with this one's, ten numbers each, held to the node's limits before they are kept: in plain
      // arrays until the end, eight bytes a number, with one corner each in the polylines)
      plannedFits(ctx.limits, { points: base + n, values: 10 * (base + n) }, `lightning (${base + n} points in ${b + 1} bolts)`);
      ctx.reserve(22 * n, `bolt ${b}'s points (plain arrays)`);
      for (let i = 0; i < n; i++) {
        P.push(r.points[i * 3], r.points[i * 3 + 1], r.points[i * 3 + 2]);
        width.push(r.width[i]); main.push(r.main[i]); order.push(r.order[i]); parent.push(r.parent[i] >= 0 ? r.parent[i] + base : -1); time.push(r.time[i]); bolt.push(b);
        branch.push(r.branch[i] + branches);
      }
      // one polyline per branch (each a run of points): the point it leaves from, then its own
      for (let i = 0, start = 0; i <= n; i++) {
        if (i < n && r.branch[i] === r.branch[start]) continue;
        const ids = r.parent[start] >= 0 ? [r.parent[start] + base] : [];
        for (let k = start; k < i; k++) ids.push(k + base);
        if (ids.length >= 2) { polys.push(ids); pMain.push(r.main[start] && r.main[i - 1] ? 1 : 0); pOrder.push(r.order[start]); pBolt.push(b); }
        start = i;
      }
      branches += r.branch[n - 1] + 1;
      strikes.push([r.strike.x, r.strike.y, r.strike.z, cn]);
      if (cn >= 0) struck[cn]++;
      if (!first) first = { r, cn };
    }
    // (and the polylines, with three numbers each, before the result is made from them)
    let corners = 0; for (const ids of polys) corners += ids.length;
    plannedFits(ctx.limits, { prims: polys.length, vertices: corners, values: 10 * (P.length / 3) + 3 * polys.length }, `lightning (${polys.length} polylines)`);
    ctx.reserve(10 * (P.length / 3) + 3 * polys.length, "the result's attributes"); ctx.reserve(corners + 2 * polys.length, "the result's polylines");
    const g = Geometry.fromPositions(Float32Array.from(P));
    g.points.set('width', 'f32', 1, Float32Array.from(width));
    g.points.set('main', 'i32', 1, Int32Array.from(main));
    g.points.set('order', 'i32', 1, Int32Array.from(order));
    g.points.set('parent', 'i32', 1, Int32Array.from(parent));
    g.points.set('branch', 'i32', 1, Int32Array.from(branch));
    g.points.set('time', 'f32', 1, Float32Array.from(time));
    g.points.set('bolt', 'i32', 1, Int32Array.from(bolt));
    g.setPolys(polys, false);
    g.prims.set('main', 'i32', 1, Int32Array.from(pMain));
    g.prims.set('order', 'i32', 1, Int32Array.from(pOrder));
    g.prims.set('bolt', 'i32', 1, Int32Array.from(pBolt));
    const mx = strikes.reduce((t, p) => t + p[0], 0) / strikes.length, mz = strikes.reduce((t, p) => t + p[2], 0) / strikes.length;
    const { r } = first;
    g.detail = {
      ...structuredClone(terrain.detail),
      lightning: {
        strike: [r.strike.x, r.strike.y, r.strike.z], conductor: first.cn, length: r.length, steps: r.steps,
        timing: structuredClone(r.timing), strikeDistance: strikeDistance(s.current),
        bolts: s.count, struck, ground: strikes.filter(p => p[3] < 0).length,
        spread: Math.sqrt(strikes.reduce((t, p) => t + (p[0] - mx) ** 2 + (p[2] - mz) ** 2, 0) / strikes.length),
        ...(s.count > 1 ? { strikes } : {}),
      },
    };
    return g;
  },
};

export default [lightning];
