// blades: grass, sedge and iris leaves as strips from root points. A blade rises from its root, arches over toward the way it
// leans, turns about its own length, and is folded along its keel into a V (three points across: edge, keel, edge) or flat
// (two). Points come blade after blade, row by row, so a page can rebuild the strips from the points and one short record per
// blade (rows, cols, kind, tint, length, random, dead, fold) instead of shipping triangles and normals.
import { Geometry } from '../geo/geometry.js';
import { pointNormals } from './modify.js';
import { pickField, sampler } from './code.js';
import { hash01 } from '../rand.js';
import { nodeMemory, plannedFits } from '../geo/limits.js';

const PROFILES = {
  sword: t => 1 - t ** 2.2,                                        // widest at the foot, drawn to a point (iris)
  grass: t => Math.sin(Math.PI * (t * 0.92 + 0.08) ** 0.7),        // narrow foot, widest a third up, pointed (grasses)
  strap: t => Math.sqrt(Math.min(1, Math.max(0, (1 - t) * 8))),    // even width, rounded tip (mondo grass, sedges)
};
// arc length of the midline per unit height: p'(t) = h ((0, 1 - 0.7 a t, 0) + out 1.4 a t)
const arcFactor = a => { let s = 0; const n = 32, f = t => Math.hypot(1 - 0.7 * a * t, 1.4 * a * t); for (let i = 0; i <= n; i++) s += f(i / n) * (i === 0 || i === n ? 1 : i % 2 ? 4 : 2); return s / (3 * n); };

const range = (doc, def) => ({ type: 'vec2', default: def, doc: `${doc} Each blade draws its own from [min, max]; a point attribute of the same name gives it exactly.` });
const blades = {
  name: 'blades', version: 1, category: 'grow',
  summary: 'Grass, sedge and iris blades from root points: each a strip that rises, arches over toward the way it leans and turns about its length, folded along its keel into a V (or flat), its width by a profile (sword, grass, strap). Points come blade after blade, row by row (a page can rebuild the strips from them and one record per blade), with quads for a mesh. Dead blades lie on the ground given as a second input.',
  inputs: { min: 1, max: 2, doc: 'Root points, one per blade (attributes may set each blade: dir, side, length, width, fold, arch, twist, twist0, kind, tint, dead). Optional second input: a height field that dead (or rest) blades lie on.' },
  settings: {
    length: range('Length along the blade (m).', [0.25, 0.4]),
    width: range('Full width at its widest (m).', [0.008, 0.012]),
    fold: range('Depth of the V at the keel, in half-widths (0 flat).', [0.25, 0.45]),
    arch: range('How far the tip travels out toward dir, in blade heights (0 straight up; over 1.6 it folds over toward the ground).', [0.6, 1.2]),
    twist: { type: 'number', default: 1.2, min: 0, doc: 'Turn gained by the tip about the blade\'s length: each blade draws from [-twist/2, twist/2] radians (or a twist attribute).' },
    twist0: { type: 'number', default: 0.4, min: 0, doc: 'Turn at the foot, drawn from [-twist0/2, twist0/2] (or a twist0 attribute).' },
    profile: { type: 'enum', values: Object.keys(PROFILES), default: 'grass', doc: "Width along the blade: 'sword' widest at the foot to a point, 'grass' narrow foot, widest a third up, pointed, 'strap' even with a rounded tip." },
    rows: { type: 'int', default: 5, min: 2, max: 64, doc: 'Points along a blade.' },
    cols: { type: 'int', default: 3, min: 2, max: 3, doc: '3: edge, keel, edge (folded into a V); 2: edge, edge (flat; shade the fold).' },
    clearance: { type: 'number', default: 0.006, min: 0, doc: 'How high above the ground (second input) dead blades lie (m).' },
    floor: { type: 'number', default: -1e6, doc: 'Dead blades lie no lower than this either (m): give the water level and they float on it.' },
    seed: { type: 'int', default: 0 },
  },
  reads: ['P (roots)', 'optional point attributes: dir (f32x3, the way it leans; default a random bearing), side (f32x3, across it; default level and square to dir), length, width, fold, arch, twist, twist0, kind, tint, dead, rest'],
  writes: ['points: P, N, uv (across 0..1, along 0..1), blade, row, and per blade: kind, tint, length, rnd, dead, fold, rows, cols', 'prims: quads', "detail.blades: blades, rows, cols, length range, record (the per-blade record's fields)"],
  example: "g.blades('hakone', roots, { length: [0.2, 0.34], width: [0.016, 0.026], fold: [0.25, 0.45], arch: [0.75, 1.25], profile: 'grass' })",
  pitfalls: ['A blade with arch over about 1.6 dips below its root height part way: give dead = 1 and the ground as a second input so it lies on it.', 'length is measured along the blade, not its height: an arching blade stands lower than its length.'],
  cook(ctx, [roots, ground], s) {
    const n = roots.pointCount, R = roots.pointCount ? roots.P : new Float32Array(0), has = k => roots.points.has(k), at = k => (has(k) ? roots.points.data(k) : null);
    const A = Object.fromEntries(['dir', 'side', 'length', 'width', 'fold', 'arch', 'twist', 'twist0', 'kind', 'tint', 'dead', 'rest'].map(k => [k, at(k)]));
    for (const k of ['dir', 'side']) if (A[k] && roots.points.get(k).size !== 3) ctx.fail('attribute_size', `${k} must be a vector of 3 (f32x3).`);
    let groundAt = null;
    if (ground) { const [, f] = pickField(ctx, ground, ''); const sm = sampler(f, ctx), h = f.layer(f.layers.has('height') ? 'height' : [...f.layers.keys()][0]); groundAt = (x, z) => sm(x, z)(h); }
    const rows = s.rows, cols = s.cols, prof = PROFILES[s.profile], np = n * rows * cols, nq = n * (rows - 1) * (cols - 1);
    // (the blades' points with their eighteen numbers each, and their quads, held to the node's limits before any is made)
    plannedFits(ctx.limits, { points: np, prims: nq, vertices: 4 * nq, values: 18 * np }, `blades (${n} blades of ${rows} x ${cols} points)`);
    const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'blades'), A32 = (k, what) => mem.alloc(Float32Array, np * k, `the blades' ${what}`);
    const P = A32(3, 'positions'), uv = A32(2, 'uv'), bladeId = mem.alloc(Int32Array, np, "the blades' ids"), rowId = mem.alloc(Int32Array, np, "the blades' rows");
    const per = { kind: A32(1, 'kind'), tint: A32(1, 'tint'), length: A32(1, 'lengths'), rnd: A32(1, 'random numbers'), dead: A32(1, 'dead'), fold: A32(1, 'fold'), rows: A32(1, 'rows').fill(rows), cols: A32(1, 'cols').fill(cols) };
    // (the quads, closed, straight into the topology's arrays, as setPolys would lay them out)
    const start = mem.alloc(Uint32Array, nq + 1, "the quads' starts"), corner = mem.alloc(Uint32Array, 4 * nq, "the quads' corners"), closed = mem.alloc(Uint8Array, nq, "the quads' closed flags").fill(1);
    const lengths = [];
    let nqs = 0;
    const pick = (i, key, r) => (A[key] ? A[key][i] : s[key][0] + (s[key][1] - s[key][0]) * r);
    let o = 0;
    for (let i = 0; i < n; i++) {
      const rr = k => hash01(s.seed, i, k), base = [R[i * 3], R[i * 3 + 1], R[i * 3 + 2]];
      const L = pick(i, 'length', rr(1)), W = pick(i, 'width', rr(2)) / 2, fold = pick(i, 'fold', rr(3)), arch = pick(i, 'arch', rr(4));
      const tw = A.twist ? A.twist[i] : (rr(5) - 0.5) * s.twist, tw0 = A.twist0 ? A.twist0[i] : (rr(6) - 0.5) * s.twist0;
      let out; if (A.dir) { const d = [A.dir[i * 3], 0, A.dir[i * 3 + 2]], l = Math.hypot(d[0], d[2]); out = l > 1e-9 ? [d[0] / l, 0, d[2] / l] : [1, 0, 0]; } else { const a = rr(7) * 2 * Math.PI; out = [Math.cos(a), 0, Math.sin(a)]; }
      let side = A.side ? [A.side[i * 3], A.side[i * 3 + 1], A.side[i * 3 + 2]] : [-out[2], 0, out[0]];
      const dead = A.dead ? A.dead[i] : 0, rest = (A.rest ? A.rest[i] > 0.5 : false) || dead > 0.5;
      const h = L / arcFactor(arch);
      for (let r = 0; r < rows; r++) {
        const t = r / (rows - 1);
        const p = [base[0] + out[0] * h * arch * t * t * 0.7, base[1] + h * (t - 0.35 * arch * t * t), base[2] + out[2] * h * arch * t * t * 0.7];
        if (rest && groundAt) p[1] = Math.max(p[1], Math.max(groundAt(p[0], p[2]), s.floor) + s.clearance);
        let T = [out[0] * arch * 1.4 * t, 1 - 0.7 * arch * t, out[2] * arch * 1.4 * t]; const tl = Math.hypot(...T); T = T.map(v => v / tl);
        const sd0 = side.map((v, k) => v - T[k] * (side[0] * T[0] + side[1] * T[1] + side[2] * T[2])), sl = Math.hypot(...sd0) || 1, sd = sd0.map(v => v / sl);
        const nr = [sd[1] * T[2] - sd[2] * T[1], sd[2] * T[0] - sd[0] * T[2], sd[0] * T[1] - sd[1] * T[0]];   // across it, and its inner face
        const a = tw0 + tw * t, c = Math.cos(a), sn = Math.sin(a), s2 = sd.map((v, k) => v * c + nr[k] * sn), n2 = nr.map((v, k) => v * c - sd[k] * sn);
        const w = W * prof(t);
        const pts = cols === 3 ? [p.map((v, k) => v - s2[k] * w), p.map((v, k) => v - n2[k] * w * fold), p.map((v, k) => v + s2[k] * w)] : [p.map((v, k) => v - s2[k] * w), p.map((v, k) => v + s2[k] * w)];
        pts.forEach((q, j) => {
          const m = o + r * cols + j; P.set(q, m * 3); uv[m * 2] = j / (cols - 1); uv[m * 2 + 1] = t; bladeId[m] = i; rowId[m] = r;
          per.kind[m] = A.kind ? A.kind[i] : 0; per.tint[m] = A.tint ? A.tint[i] : rr(8); per.length[m] = L; per.rnd[m] = rr(9); per.dead[m] = dead; per.fold[m] = fold;
        });
        if (r < rows - 1) for (let j = 0; j < cols - 1; j++) { const a0 = o + r * cols + j; start[nqs] = 4 * nqs; corner.set([a0, a0 + 1, a0 + cols + 1, a0 + cols], 4 * nqs); nqs++; }
      }
      lengths.push(L); o += rows * cols;
    }
    for (let k = 0; k < P.length; k++) if (!Number.isFinite(P[k])) ctx.fail('nan_written', `blade ${Math.floor(k / 3 / rows / cols)} has a point at ${P[k]}.`, { hint: 'Check length, width and the root positions.' });
    start[nq] = 4 * nq;
    const g = Geometry.fromPositions(P);
    g.setTopology(start, corner, closed);
    g.points.set('uv', 'f32', 2, uv); g.points.set('blade', 'i32', 1, bladeId); g.points.set('row', 'i32', 1, rowId);
    for (const [k, d] of Object.entries(per)) g.points.set(k, 'f32', 1, d);
    g.points.set('N', 'f32', 3, pointNormals(g));
    g.detail.blades = { blades: n, rows, cols, points: np, length: n ? [Math.min(...lengths), lengths.reduce((a, b) => a + b, 0) / n, Math.max(...lengths)] : [0, 0, 0], record: 'rows, cols, kind, tint, length, rnd, dead, fold' };
    return g;
  },
};

export default [blades];
