// streambed: the bed under running water, worked the way water works it.
//
// From the ground (a height field), the water solved over it (the `shallow` op's depth and velocity), and what lies in it
// (stones and pebbles as meshes):
//   sorted    the current keeps what it cannot move. The largest grain the water can roll is where the bed shear stress
//             from Manning's friction reaches Shields' threshold of motion: D = n^2 u^2 / (theta_c (s - 1) h^(1/3)). Coarse
//             gravel stays in the fast runs, fine gravel and sand where it slackens, silt in the pools. By still water the
//             waves sort by height instead: silt deep down, sand in the shallows, a line of coarse stones at the waterline,
//             mixed gravel above it. Dry ground is a bar of mixed gravel, sandier in patches.
//   shaped    a hollow scoured round the upstream face and the flanks of every stone the water strikes (as wide as a share of
//             the stone), a tail of sand in its lee, silt draped over the pools, a small step where still water laps the
//             shore and a low bank thrown up above it, ripples across slow sandy water (and along the shore of still water),
//             low swells; all kept under the water's surface and within set limits.
//   gravel    small stones scattered by a density that follows the grain (thickest on coarse stretches and at the margins,
//             few on sand, hardly any on silt), none inside a stone, a few showing from under the thin rims of pebbles; each
//             with a size, and lying as water leaves them: flat faces dipping upstream, long axes across the flow.
import { Geometry } from '../geo/geometry.js';
import { nodeMemory, plannedFits, workCounter } from '../geo/limits.js';
import { pickField, codeHelpers } from './code.js';
import { meshQuery, curveQuery } from '../geo/query.js';

const range2 = (lo, hi, doc, min = 0) => ({ type: 'vec2', default: [lo, hi], min, doc });
// the layers the bed adds to the ground's field (a value a cell each)
const STREAMBED_LAYERS = ['depth', 'speed', 'ux', 'uz', 'level', 'margin', 'top', 'covered', 'near', 'girth', 'crown', 'tx', 'tz', 'grain', 'moves', 'dz', 'density'];

/** The largest grain (metres) that water of depth h (m) running at u (m/s) can move: Manning's bed shear against Shields. */
export function movableGrain(u, h, { manning = 0.035, shields = 0.047, density = 2650 } = {}) {
  return manning * manning * u * u / (shields * (density / 1000 - 1) * Math.cbrt(Math.max(h, 0.004)));
}

const streambed = {
  name: 'streambed', version: 2, category: 'fields',
  summary: "The bed under running water, worked as water works it: sorted by what the current can move (Manning's bed friction against Shields' threshold: coarse in the runs, sand where it slackens, silt in the pools; by still water sorted by height above it), scoured into hollows round the upstream face and flanks of stones with tails of sand in their lee, ripples, a step where still water laps the shore, all kept under the water's surface; and small gravel scattered by grain, lying as the water leaves it.",
  inputs: { min: 2, max: 4, doc: "[ground, flow, solids?, along?]: ground: a height field (the cells to work; layer height; optional shore: signed distance to still water's edge, negative in it, which turns on the sorting, step and bank of a shore; optional cover: 0..1 where gravel may lie). flow: a height field from shallow (height, water, u, v); cells outside it are dry. solids: stones and pebbles as meshes (their tops are found by rays, their girth from each connected piece). along: a curve down the stream (ripples run across it; without one, across the mean flow)." },
  settings: {
    level: { type: 'number', default: 0, doc: 'The still water (pond, lake) the shore is sorted against (m).' },
    manning: { type: 'number', default: 0.035, min: 0, doc: "Manning's n of the bed." },
    shields: { type: 'number', default: 0.047, min: 0, doc: "Shields' critical number (0.03 to 0.06)." },
    sizes: range2(0.0002, 0.025, 'Grain sizes (m) at grain 0 (silt) and 1 (coarse gravel), on a log scale: 1/3 is sand, 2/3 fine gravel.'),
    bar: { type: 'number', default: 0.62, min: 0, max: 1, doc: 'Grain of the dry bar of mixed gravel.' },
    patchiness: { type: 'number', default: 0.9, min: 0, doc: 'How much the grain varies in patches.' },
    lag: { type: 'number', default: 0.88, min: 0, max: 1, doc: 'Grain of the line of coarse stones left at still water\'s edge.' },
    reach: { type: 'number', default: 0.24, min: 0, doc: 'No hollow or tail reaches further than this from its stone (m).' },
    width: { type: 'number', default: 0.45, min: 0, doc: "A hollow's width as a share of its stone's girth (kept between 2 and 10 cm)." },
    scour: { type: 'number', default: 0.024, min: 0, doc: 'Depth of the hollow at the upstream face of a stone in fast water (m).' },
    fill: { type: 'number', default: 0.006, min: 0, doc: 'Height of the tail of sand in its lee (m).' },
    settle: { type: 'number', default: 0.003, min: 0, doc: 'How far a stone beds itself in out of the current (m).' },
    silt: { type: 'number', default: 0.003, min: 0, doc: 'How proud silt lies in the pools (m).' },
    step: { type: 'number', default: 0.006, min: 0, doc: 'The step cut where still water laps the shore (m).' },
    bank: { type: 'number', default: 0.004, min: 0, doc: 'The low bank thrown up above it (m).' },
    lumps: { type: 'number', default: 0.0022, min: 0, doc: 'Low swells and dips a hand across (m).' },
    ripples: { type: 'vec2', default: [0.07, 0.005], min: 0, doc: 'Wavelength and height of current ripples on slow sand (m).' },
    lapRipples: { type: 'vec2', default: [0.06, 0.004], min: 0, doc: 'Wavelength and height of the ripples along still water\'s shore (m).' },
    limits: { type: 'vec2', default: [-0.02, 0.005], doc: 'The shaping stays between these (m): down, up. Never above the water\'s surface.' },
    gravel: { type: 'int', default: 0, min: 0, max: 2000000, doc: 'Small stones to scatter (0: none). About four in five find room.' },
    gravelSizes: { type: 'vec3', default: [0.009, 0.022, 0.045], min: 0, doc: 'Smallest, largest on sand, largest on coarse gravel (m).' },
    margins: { type: 'number', default: 0.9, min: 0, doc: 'How much more gravel lies toward the edges of the bed (cover fading).' },
    seed: { type: 'int', default: 0 },
  },
  reads: ['ground: height, shore?, cover?', 'flow: height, water, u, v', 'solids: P, polygons', 'along: a polyline'],
  writes: ['field layers: grain (0 silt, 1/3 sand, 2/3 fine gravel, 1 coarse), dz (m), moves (m: the largest grain the water moves), depth, speed, ux, uz, level (the water\'s surface), margin (1 in the water .. 0 a hand out), covered, top, near (to the nearest stone), tx and tz (the way to it), girth, crown, density', 'points: the small stones (size, yaw, up, grain)', 'detail.streambed'],
  example: "g.streambed('bed', [cells, flow, stones, centreline], { level: 0, gravel: 50000 })",
  pitfalls: [
    'The cells are the ground field\'s: give it the resolution the bed needs (1 to 2 cm); the flow is sampled between its own cells.',
    'Hollows and tails need a flow to face: on still or dry ground a stone only beds itself in.',
    'Grain follows velocity squared: a solve that has not settled gives a patchy bed.',
  ],
  cook(ctx, inputs, s) {
    const [ground, flowGeo, solids, along] = inputs;
    const g = ground.clone(), [, F] = pickField(ctx, g), [nx, nz] = F.dims, n = nx * nz, dx = F.dx, ox = F.origin[0], oz = F.origin[2];
    const H = F.layer('height'), shore = F.layers.get('shore') ?? null, cover = F.layers.get('cover') ?? null;
    const { noise, smooth, lerp, clamp, rand } = codeHelpers(s.seed);
    const X = i => ox + ((i % nx) + 0.5) * dx, Z = i => oz + (Math.floor(i / nx) + 0.5) * dx;

    // ---- the flow, on its own grid: depth, velocity, the water's surface carried a few cells onto stones standing in it,
    // and a soft margin round the water (1 in it, fading to nothing a hand's breadth out on dry ground)
    const [, W] = pickField(ctx, flowGeo);
    for (const l of ['height', 'water', 'u', 'v']) if (!W.layers.has(l)) ctx.fail('missing_layer', `The flow needs the layer '${l}' (the shallow op's result).`, { hint: `Layers here: ${[...W.layers.keys()].join(', ')}.` });
    const [wx, wz] = W.dims, wn = wx * wz, wdx = W.dx, wox = W.origin[0], woz = W.origin[2], wh = W.layer('water'), wb = W.layer('height'), wu = W.layer('u'), wv = W.layer('v');
    // (what the ground's field comes out with, the layers it has and the ones the bed adds, held to the node's limits before
    // any is made)
    const adds = STREAMBED_LAYERS.filter(k => !F.layers.has(k)).length;
    plannedFits(ctx.limits, { values: (F.layers.size + adds) * n }, `streambed (${F.layers.size + adds} layers of ${nx} x ${nz} cells)`);
    // (its working arrays, the flow's cells' and the ground's, on the node's account: the level's next pass one more)
    const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'streambed');
    const wet = mem.alloc(Uint8Array, wn, 'the wet cells'); for (let k = 0; k < wn; k++) wet[k] = wh[k] > 0.003 || wb[k] + wh[k] < s.level - 0.003 ? 1 : 0;
    mem.reserve(wn, "the water level's next pass");
    let level = mem.alloc(Float32Array, wn, 'the water level').fill(NaN); for (let k = 0; k < wn; k++) if (wet[k]) level[k] = wb[k] + wh[k];
    for (let pass = 0; pass < 5; pass++) {
      const next = level.slice();
      for (let k = 0; k < wn; k++) {
        if (!Number.isNaN(level[k])) continue;
        const i = k % wx, j = Math.floor(k / wx); let sum = 0, c = 0;
        for (const [a, b] of [[i - 1, j], [i + 1, j], [i, j - 1], [i, j + 1]]) if (a >= 0 && b >= 0 && a < wx && b < wz && !Number.isNaN(level[b * wx + a])) { sum += level[b * wx + a]; c++; }
        if (c) next[k] = sum / c;
      }
      level = next;
    }
    for (let k = 0; k < wn; k++) if (Number.isNaN(level[k])) level[k] = wb[k];
    let margin = mem.alloc(Float32Array, wn, "the water's margin"); margin.set(wet);
    for (let pass = 0; pass < 4; pass++) {
      const t = mem.alloc(Float32Array, wn, "the water's margin");
      for (let j = 0; j < wz; j++) for (let i = 0; i < wx; i++) {
        let sum = 0, w = 0;
        for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const ii = Math.min(wx - 1, Math.max(0, i + a)), jj = Math.min(wz - 1, Math.max(0, j + b)), q = (a ? 1 : 2) * (b ? 1 : 2); sum += margin[jj * wx + ii] * q; w += q; }
        t[j * wx + i] = sum / w;
      }
      margin = t;
    }
    const wsample = (arr, x, z, outside) => {
      const fx = (x - wox) / wdx - 0.5, fz = (z - woz) / wdx - 0.5;
      if (fx < 0 || fz < 0 || fx > wx - 1 || fz > wz - 1) return outside;
      const i = Math.min(Math.floor(fx), wx - 2), j = Math.min(Math.floor(fz), wz - 2), tx = fx - i, tz = fz - j, k = j * wx + i;
      return (arr[k] * (1 - tx) + arr[k + 1] * tx) * (1 - tz) + (arr[k + wx] * (1 - tx) + arr[k + wx + 1] * tx) * tz;
    };
    const depthW = mem.alloc(Float32Array, wn, "the water's depth");
    for (let k = 0; k < wn; k++) { const h = wh[k]; depthW[k] = wet[k] ? Math.max(h, wb[k] + h < s.level ? s.level - wb[k] : 0) : 0; }

    // ---- what lies on the ground: the solids' tops (a ray down at every cell), which piece, and each piece's girth
    const depth = F.addLayer('depth'), speed = F.addLayer('speed'), ux = F.addLayer('ux'), uz = F.addLayer('uz'), lev = F.addLayer('level'), marg = F.addLayer('margin');
    const top = F.addLayer('top'), covered = F.addLayer('covered'), near = F.addLayer('near'), girth = F.addLayer('girth'), crown = F.addLayer('crown');
    for (let i = 0; i < n; i++) {
      const x = X(i), z = Z(i);
      depth[i] = Math.max(0, wsample(depthW, x, z, 0)); ux[i] = wsample(wu, x, z, 0); uz[i] = wsample(wv, x, z, 0); speed[i] = Math.hypot(ux[i], uz[i]);
      lev[i] = wsample(level, x, z, H[i]); marg[i] = clamp(wsample(margin, x, z, 0), 0, 1);
      if (depth[i] < 0.003) { ux[i] = uz[i] = speed[i] = 0; depth[i] = 0; }
    }
    const piece = mem.alloc(Int32Array, n, "the cells' pieces").fill(-1);
    let pieceGirth = [];
    if (solids && solids.primCount) {
      // connected pieces (prims sharing points), and each one's girth: its widest extent seen from above
      const np = solids.pointCount, parent = mem.alloc(Int32Array, np, "the solids' points' parents"), find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
      for (let i = 0; i < np; i++) parent[i] = i;
      for (let p = 0; p < solids.primCount; p++) { const a = find(solids.vertPoint[solids.primStart[p]]); for (let v = solids.primStart[p] + 1; v < solids.primStart[p + 1]; v++) { const b = find(solids.vertPoint[v]); if (a !== b) parent[b] = a; } }
      const ids = new Map(), SP = solids.P, lo = [], hi = [];
      const pid = mem.alloc(Int32Array, np, "the solids' points' pieces"); for (let i = 0; i < np; i++) { const r = find(i); let k = ids.get(r); if (k === undefined) { k = ids.size; ids.set(r, k); lo.push([Infinity, Infinity]); hi.push([-Infinity, -Infinity]); } pid[i] = k; lo[k][0] = Math.min(lo[k][0], SP[i * 3]); lo[k][1] = Math.min(lo[k][1], SP[i * 3 + 2]); hi[k][0] = Math.max(hi[k][0], SP[i * 3]); hi[k][1] = Math.max(hi[k][1], SP[i * 3 + 2]); }
      pieceGirth = lo.map((l, k) => Math.max(hi[k][0] - l[0], hi[k][1] - l[1]));
      const q = meshQuery(solids), primPiece = mem.alloc(Int32Array, solids.primCount, "the solids' prims' pieces");
      for (let p = 0; p < solids.primCount; p++) primPiece[p] = pid[solids.vertPoint[solids.primStart[p]]];
      for (let i = 0; i < n; i++) {
        const hit = q.intersect(X(i), H[i] + 4, Z(i), 0, -4.05, 0);
        top[i] = hit ? Math.max(H[i], hit.y) : H[i];
        if (hit && hit.y - H[i] > 0.004) { covered[i] = 1; piece[i] = primPiece[hit.prim]; }
      }
    } else for (let i = 0; i < n; i++) top[i] = H[i];
    // the nearest covered cell, its piece and how high it stands just inside its edge: a distance transform over the cells
    // (8-neighbour propagation of each cell's nearest covered cell, two passes and a correction pass)
    const best = mem.alloc(Int32Array, n, 'the nearest covered cells').fill(-1); for (let i = 0; i < n; i++) if (covered[i]) best[i] = i;
    const d2 = i => { const b = best[i]; if (b < 0) return Infinity; const ax = (b % nx) - (i % nx), az = Math.floor(b / nx) - Math.floor(i / nx); return ax * ax + az * az; };
    const relaxFrom = (i, j) => { const b = best[j]; if (b < 0) return; const ax = (b % nx) - (i % nx), az = Math.floor(b / nx) - Math.floor(i / nx), d = ax * ax + az * az; if (d < d2(i)) best[i] = b; };
    for (let rep = 0; rep < 2; rep++) {
      for (let j = 0; j < nz; j++) { for (let i = 0; i < nx; i++) { const k = j * nx + i; if (i > 0) relaxFrom(k, k - 1); if (j > 0) { relaxFrom(k, k - nx); if (i > 0) relaxFrom(k, k - nx - 1); if (i < nx - 1) relaxFrom(k, k - nx + 1); } } for (let i = nx - 1; i >= 0; i--) { const k = j * nx + i; if (i < nx - 1) relaxFrom(k, k + 1); } }
      for (let j = nz - 1; j >= 0; j--) { for (let i = nx - 1; i >= 0; i--) { const k = j * nx + i; if (i < nx - 1) relaxFrom(k, k + 1); if (j < nz - 1) { relaxFrom(k, k + nx); if (i < nx - 1) relaxFrom(k, k + nx + 1); if (i > 0) relaxFrom(k, k + nx - 1); } } for (let i = 0; i < nx; i++) { const k = j * nx + i; if (i > 0) relaxFrom(k, k - 1); } }
    }
    const towardX = F.addLayer('tx'), towardZ = F.addLayer('tz');      // the way to the nearest stone (unit, from above)
    for (let i = 0; i < n; i++) {
      near[i] = s.reach; crown[i] = H[i];
      const b = best[i]; if (b < 0) continue;
      const ax = ((b % nx) - (i % nx)) * dx, az = (Math.floor(b / nx) - Math.floor(i / nx)) * dx, d = Math.max(Math.hypot(ax, az) - 0.5 * dx, 0);
      if (d >= s.reach) continue;
      near[i] = d; girth[i] = pieceGirth[piece[b]] ?? 0; crown[i] = top[b];
      const l = Math.hypot(ax, az); if (l > 1e-9) { towardX[i] = ax / l; towardZ[i] = az / l; }
    }

    // ---- sorted: grain 0 silt, 1/3 sand, 2/3 fine gravel, 1 coarse
    const grain = F.addLayer('grain'), moves = F.addLayer('moves'), lg0 = Math.log10(s.sizes[0]), lg1 = Math.log10(s.sizes[1]);
    for (let i = 0; i < n; i++) {
      const x = X(i), z = Z(i), e = H[i] - s.level;
      const patch = noise(x * 2.3 + 11, 11, z * 2.3 + 11), speck = noise(x * 9 + 3, 3, z * 9 + 3);
      const barG = clamp(s.bar + (patch - 0.5) * s.patchiness + (speck - 0.5) * 0.25, 0, 1);
      // by still water the waves sort it by height: silt in the deep, sand in the shallows, the coarse left at the waterline
      const cusp = noise(x * 1.3, 7, z * 1.3) - 0.5;
      const lapped = lerp(lerp(0.04, 0.36, smooth(-0.55, -0.2, e)), s.lag, smooth(-0.075 + cusp * 0.03, -0.012, e));
      const byShore = shore ? 1 - smooth(0.3, 1.2, shore[i]) : 0;              // (still water's sorting needs the ground's shore layer)
      let gr = lerp(barG, lerp(lapped, barG, smooth(0.015, 0.075 + cusp * 0.04, e)), byShore);
      // in running water the bed keeps what the water cannot move
      const D = movableGrain(speed[i], depth[i], s); moves[i] = D;
      const kept = clamp((Math.log10(Math.max(D, s.sizes[0] * 0.1)) - lg0) / (lg1 - lg0), 0, 1);
      const running = smooth(0.003, 0.014, depth[i]) * smooth(0.005, 0.03, speed[i]);
      gr = lerp(gr, clamp(kept * 0.9 + (speck - 0.5) * 0.2 + (patch - 0.5) * 0.15, 0, 1), running);
      // the water's own edge keeps a line of coarser stones
      const edge = smooth(0.05, 0.3, marg[i]) * (1 - smooth(0.5, 0.85, marg[i])) * (depth[i] < 0.003 ? 1 : 0.5);
      grain[i] = clamp(Math.max(gr, edge * (0.6 + 0.5 * patch)), 0, 1);
    }

    // ---- shaped: scour and fill, silt, the shore's step and bank, swells; then ripples; then kept within the limits
    const dz = F.addLayer('dz');
    let alongOf = null;
    if (along && along.primCount) {
      const c = along.clone(), P = c.P, m = c.pointCount, a = new Float32Array(m);
      for (let p = 0; p < c.primCount; p++) { let acc = 0; for (let v = c.primStart[p]; v < c.primStart[p + 1]; v++) { const q = c.vertPoint[v]; if (v > c.primStart[p]) { const r = c.vertPoint[v - 1]; acc += Math.hypot(P[q * 3] - P[r * 3], P[q * 3 + 2] - P[r * 3 + 2]); } a[q] = acc; } }
      for (let q = 0; q < m; q++) P[q * 3 + 1] = 0;                         // (measured from above)
      c.points.set('along_', 'f32', 1, a);
      const cq = curveQuery(c); alongOf = (x, z) => { const h = cq.nearest(x, 0, z); return h ? h.at('along_') : 0; };
    } else {
      let mx = 0, mz = 0; for (let i = 0; i < n; i++) { mx += ux[i]; mz += uz[i]; }
      const l = Math.hypot(mx, mz) || 1; alongOf = (x, z) => (x * mx + z * mz) / l;
    }
    for (let i = 0; i < n; i++) {
      const x = X(i), z = Z(i), e = H[i] - s.level, w = smooth(0.003, 0.014, depth[i]);
      const fdx = speed[i] > 1e-4 ? ux[i] / speed[i] : 0, fdz = speed[i] > 1e-4 ? uz[i] / speed[i] : 0;
      const hw = clamp(s.width * girth[i], 0.02, 0.10), touch = near[i] < s.reach ? 1 : 0, by = touch * Math.exp(-(near[i] * near[i]) / (hw * hw));
      const up = towardX[i] * fdx + towardZ[i] * fdz;                    // 1: the stone stands straight downstream of here: its upstream face
      const power = smooth(0.12, 1.0, speed[i]) * w, big = lerp(0.5, 1.0, smooth(0.04, 0.3, girth[i]));
      let d = -s.scour * power * big * by * lerp(0.3, 1.0, smooth(-0.35, 0.6, up)) * smooth(-0.8, -0.45, up);   // (none straight downstream)
      d += s.fill * power * smooth(-0.35, -0.85, up) * touch * Math.exp(-(near[i] * near[i]) / (hw * hw * 5));       // the tail in the lee
      d -= s.settle * by * (1 - power);
      d += s.silt * w * smooth(0.3, 0.12, grain[i]);
      const cusp = noise(x * 1.3, 7, z * 1.3), pond = shore ? 1 - smooth(0.25, 0.6, shore[i]) : 0;
      const a = (e + 0.012) / 0.014, b = (e - 0.032) / 0.016, c2 = e / 0.035;
      d -= s.step * Math.exp(-a * a) * pond;
      d += s.bank * Math.exp(-b * b) * pond * lerp(0.3, 1.3, cusp);
      d -= s.settle * 1.6 * by * Math.exp(-c2 * c2) * pond;
      d += s.lumps * ((noise(x * 6.5 + 5, 5, z * 6.5 + 5) - 0.5) * 2 + (noise(x * 17 + 9, 9, z * 17 + 9) - 0.5) * 0.9);
      // ripples: across the current on slow sand (crests bowed downstream where it runs faster), along still water's shore
      const sandy = smooth(0.14, 0.26, grain[i]) * (1 - smooth(0.44, 0.58, grain[i]));
      if (sandy > 0) {
        const warp = noise(x * 2.7 + 2, 2, z * 2.7 + 2) * 2.4 + noise(x * 8 + 6, 6, z * 8 + 6) * 0.5;
        const run = smooth(0.006, 0.022, depth[i]) * smooth(0.03, 0.1, speed[i]) * (1 - smooth(0.4, 0.7, speed[i]));
        if (run > 0) { const ph = (alongOf(x, z) / s.ripples[0] + warp) * 2 * Math.PI; d += s.ripples[1] * 0.5 * Math.sin(ph + 0.6 * Math.sin(ph)) * sandy * run; }
        // the lapping draws lower ones that run along the shore, in patches (a lake's wave ripples are never one even field)
        const lap = smooth(-0.015, -0.04, e) * (1 - smooth(-0.12, -0.25, e)) * (shore ? 1 - smooth(0, 0.3, shore[i]) : 1) * smooth(0.45, 0.7, noise(x * 1.9 + 31, 31, z * 1.9 + 31));
        if (lap > 0 && shore) { const ph2 = (shore[i] / s.lapRipples[0] + warp * 1.4 + noise(x * 5.3 + 41, 41, z * 5.3 + 41) * 1.2) * 2 * Math.PI; d += s.lapRipples[1] * 0.5 * Math.sin(ph2) * sandy * lap; }
      }
      // never above the water, nor sinking away from its edge
      d = clamp(d, s.limits[0], s.limits[1]);
      if (depth[i] > 0.003) d = Math.min(d, clamp(lev[i] - H[i] - 0.006, 0, s.limits[1]));
      else if (marg[i] > 0.03) d = Math.max(d, -0.003);
      dz[i] = d;
    }

    // ---- gravel: how thickly small stones lie, then where each one lies and how
    const density = F.addLayer('density');
    for (let i = 0; i < n; i++) {
      const x = X(i), z = Z(i), cv = cover ? cover[i] : 1;
      let where = smooth(0.45, 0.75, cv) * (1 + s.margins * (1 - smooth(0.7, 0.98, cv)));
      where *= lerp(0.3, 1.3, smooth(0.36, 0.62, noise(x * 3.3 + 21, 21, z * 3.3 + 21)));
      const byGrain = lerp(0.05, 1, smooth(0.12, 0.6, grain[i])) * lerp(1, 1.5, smooth(0.7, 0.95, grain[i]));
      const deep = 1 - 0.85 * smooth(0.12, 0.6, s.level - H[i]) * (shore && shore[i] < 0 ? 1 : 0);
      const room = covered[i] > 0.5 ? (top[i] - H[i] < 0.02 ? 0.5 : 0) : 1;
      const gxs = ((H[Math.min(i + 1, n - 1)] - H[Math.max(i - 1, 0)]) / (2 * dx)), gzs = ((H[Math.min(i + nx, n - 1)] - H[Math.max(i - nx, 0)]) / (2 * dx));
      density[i] = where * byGrain * deep * room * (1 - smooth(0.4, 0.85, Math.hypot(gxs, gzs)));
    }
    const out = { P: [], size: [], yaw: [], up: [], grain: [] };
    if (s.gravel > 0) {
      let total = 0; const cum = mem.alloc(Float64Array, n, "the gravel's running density"); for (let i = 0; i < n; i++) { total += density[i]; cum[i] = total; }
      if (total > 0) {
        const [s0, sSand, s1] = s.gravelSizes, place = [];
        for (let k = 0; k < s.gravel; k++) {
          const r = rand(k, 1) * total; let a = 0, b = n - 1; while (a < b) { const m = (a + b) >> 1; if (cum[m] < r) a = m + 1; else b = m; }
          place.push([X(a) + (rand(k, 2) - 0.5) * dx, Z(a) + (rand(k, 3) - 0.5) * dx]);
        }
        // a little relaxation so they lie apart, not in clumps
        let dmax = 0; for (let i = 0; i < n; i++) dmax = Math.max(dmax, density[i]);
        const gravelWork = workCounter(ctx.limits, 'gravel', { where: 'streambed', product: `stones looked at round each of ${place.length} as it is moved apart`, ask: 'Less gravel, or a cover that spreads it' });
        const spacing = Math.sqrt((total / dmax * dx * dx) / Math.max(place.length, 1)) * 0.6, cell = Math.max(spacing, dx), grid = new Map();
        const keyOf = (x, z) => Math.floor(x / cell) * 73856093 ^ Math.floor(z / cell) * 19349663;
        for (let rep = 0; rep < 2; rep++) {
          grid.clear(); place.forEach((p, k) => { const kk = keyOf(p[0], p[1]); (grid.get(kk) ?? grid.set(kk, []).get(kk)).push(k); });
          // (the stones each one looks at round it, counted before it looks: WORK_LIMITS.gravel; stones heaped where the
          // density gathers in one cell would each look at all the others)
          let looks = 0;
          for (const p of place) { const cx = Math.floor(p[0] / cell), cz = Math.floor(p[1] / cell); looks += 9; for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) looks += grid.get((cx + a) * 73856093 ^ (cz + b) * 19349663)?.length ?? 0; }
          gravelWork.add(looks);
          const moved = place.map(p => p.slice());
          place.forEach((p, k) => {
            let fx = 0, fz = 0; const cx = Math.floor(p[0] / cell), cz = Math.floor(p[1] / cell);
            for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const q of grid.get((cx + a) * 73856093 ^ (cz + b) * 19349663) ?? []) {
              if (q === k) continue; const ex = p[0] - place[q][0], ez = p[1] - place[q][1], d = Math.hypot(ex, ez); if (d < spacing && d > 1e-9) { const f = (spacing - d) / spacing * 0.25 * spacing; fx += ex / d * f; fz += ez / d * f; }
            }
            moved[k][0] += fx; moved[k][1] += fz;
          });
          for (let k = 0; k < place.length; k++) place[k] = moved[k];
        }
        const sampleAt = (arr, x, z) => { const fx = Math.min(Math.max((x - ox) / dx - 0.5, 0), nx - 1.001), fz = Math.min(Math.max((z - oz) / dx - 0.5, 0), nz - 1.001), i = Math.floor(fx), j = Math.floor(fz), tx = fx - i, tz = fz - j, k = j * nx + i; return (arr[k] * (1 - tx) + arr[k + 1] * tx) * (1 - tz) + (arr[k + nx] * (1 - tx) + arr[k + nx + 1] * tx) * tz; };
        const cellOf = (x, z) => Math.min(nz - 1, Math.max(0, Math.floor((z - oz) / dx))) * nx + Math.min(nx - 1, Math.max(0, Math.floor((x - ox) / dx)));
        place.forEach(([x, z], k) => {
          const c = cellOf(x, z), gr = sampleAt(grain, x, z), coarse = smooth(0.4, 0.95, gr);
          const size = lerp(s0, lerp(sSand, s1, coarse), Math.pow(rand(k, 4), lerp(4.5, 2.2, coarse)));
          // under a stone or a pebble: only where its edge is thin enough for this one to show from under it
          if (covered[c] > 0.5 && top[c] - H[c] > 0.45 * size) return;
          const gx = (sampleAt(H, x + dx, z) - sampleAt(H, x - dx, z)) / (2 * dx), gz = (sampleAt(H, x, z + dx) - sampleAt(H, x, z - dx)) / (2 * dx);
          let n0 = [-gx, 1, -gz];
          const lean = smooth(1.2 * size, 0.3 * size, near[c]) * lerp(0.2, 0.7, rand(k, 5));            // touching a stone: tipped up against it
          n0 = [n0[0] - towardX[c] * lean, n0[1], n0[2] - towardZ[c] * lean];
          let yaw = rand(k, 6) * 2 * Math.PI;
          const run = smooth(0.15, 0.6, speed[c]) * smooth(0.003, 0.012, depth[c]);
          if (run > 0 && speed[c] > 1e-4) {
            const fdx = ux[c] / speed[c], fdz = uz[c] / speed[c], dip = run * lerp(0.15, 0.4, rand(k, 7));
            n0 = [n0[0] - fdx * dip, n0[1], n0[2] - fdz * dip];                                           // dipping upstream
            if (rand(k, 8) < run) yaw = Math.atan2(fdx, fdz) + (rand(k, 9) - 0.5) * 1.2;                  // long axis across the flow
          }
          n0 = [n0[0] + (rand(k, 10) - 0.5) * 0.22, n0[1], n0[2] + (rand(k, 11) - 0.5) * 0.22];
          const l = Math.hypot(...n0);
          out.P.push(x, sampleAt(H, x, z) + sampleAt(dz, x, z), z); out.size.push(size); out.yaw.push(((yaw % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)); out.up.push(n0[0] / l, n0[1] / l, n0[2] / l); out.grain.push(gr);
        });
      }
    }
    const res = g;
    if (out.P.length) {
      const pts = Geometry.fromPositions(Float32Array.from(out.P));
      res.points = pts.points;
      res.points.set('size', 'f32', 1, Float32Array.from(out.size)); res.points.set('yaw', 'f32', 1, Float32Array.from(out.yaw));
      res.points.set('up', 'f32', 3, Float32Array.from(out.up)); res.points.set('grain', 'f32', 1, Float32Array.from(out.grain));
    }
    // what came of it
    let open = 0; const share = [0, 0, 0, 0]; let lo = 0, hi = 0;
    for (let i = 0; i < n; i++) { lo = Math.min(lo, dz[i]); hi = Math.max(hi, dz[i]); if (covered[i] > 0.5) continue; open++; share[grain[i] < 0.17 ? 0 : grain[i] < 0.5 ? 1 : grain[i] < 0.83 ? 2 : 3]++; }
    res.detail.streambed = { cells: n, open, silt: +(share[0] / Math.max(open, 1)).toFixed(4), sand: +(share[1] / Math.max(open, 1)).toFixed(4), fineGravel: +(share[2] / Math.max(open, 1)).toFixed(4), coarse: +(share[3] / Math.max(open, 1)).toFixed(4), dzMin: +lo.toFixed(5), dzMax: +hi.toFixed(5), gravel: out.size.length, pieces: pieceGirth.length };
    return res;
  },
};

export default [streambed];
