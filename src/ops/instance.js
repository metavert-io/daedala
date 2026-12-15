// Ops that place things: scatter (points on surfaces), copytopoints (instances), sweep (tubes along curves).
import { Geometry, triangulate } from '../geo/geometry.js';
import { rng } from '../rand.js';
import { mergeAll } from './modify.js';
import { nodeMemory, plannedFits } from '../geo/limits.js';

// ------------------------------------------------------------------ scatter
const scatter = {
  name: 'scatter', version: 1, category: 'place',
  summary: 'Random points on the polygons of the input, evenly by area. Each point gets the surface normal N, the prim it came from (sourceprim) and every float point attribute of the surface, interpolated.',
  inputs: { min: 1, max: 1 },
  settings: {
    count: { type: 'int', default: 1000, min: 0, max: 50e6 },
    seed: { type: 'int', default: 0 },
    densityAttrib: { type: 'string', default: '', doc: 'Optional f32 point attribute that weights where points land (0 = none there).' },
  },
  // (the points it is asked for, past GEO_LIMITS.points when count says so)
  limits: s => ({ points: s.count }),
  reads: ['P', '(float point attribs)'], writes: ['P', 'N', 'sourceprim'],
  example: "g.scatter('pebbles', ground, { count: 5000, seed: 7 })",
  cook(ctx, [src], s) {
    const { tri, prim } = triangulate(src), nt = prim.length;
    if (!nt) ctx.fail('no_surface', 'scatter needs closed polygons to scatter on; the input has none.', { hint: 'Polylines and loose points have no area.' });
    const P = src.P, vp = src.vertPoint, dens = s.densityAttrib ? src.points.data(s.densityAttrib, { type: 'f32', size: 1 }) : null;
    const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'scatter');
    const cdf = mem.alloc(Float64Array, nt, "the triangles' running areas"), triN = mem.alloc(Float32Array, nt * 3, "the triangles' normals");
    let total = 0;
    for (let t = 0; t < nt; t++) {
      const a = vp[tri[t * 3]] * 3, b = vp[tri[t * 3 + 1]] * 3, c = vp[tri[t * 3 + 2]] * 3;
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], wx = P[c] - P[a], wy = P[c + 1] - P[a + 1], wz = P[c + 2] - P[a + 2];
      const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx, l = Math.hypot(nx, ny, nz);
      let area = l / 2;
      if (dens) area *= Math.max(0, (dens[vp[tri[t * 3]]] + dens[vp[tri[t * 3 + 1]]] + dens[vp[tri[t * 3 + 2]]]) / 3);
      total += area; cdf[t] = total;
      if (l > 0) { triN[t * 3] = nx / l; triN[t * 3 + 1] = ny / l; triN[t * 3 + 2] = nz / l; }
    }
    if (!(total > 0)) ctx.fail('no_surface', 'The surface has zero area (or zero density everywhere).');
    const floats = [...src.points.map.values()].filter(a => a.type === 'f32' && a.name !== 'P' && a.name !== 'N');
    // (what it is about to make, P, N, sourceprim and every float attribute carried over, within the node's limits first)
    plannedFits(ctx.limits, { points: s.count, values: s.count * (7 + floats.reduce((a, f) => a + f.size, 0)) }, `scatter (${s.count} points)`);
    const n = s.count, out = new Float32Array(n * 3), N = new Float32Array(n * 3), sp = new Int32Array(n), extra = floats.map(a => mem.alloc(Float32Array, n * a.size, `the ${a.name} attribute carried over`));
    const r = rng(s.seed);
    for (let i = 0; i < n; i++) {
      const x = r() * total;
      let lo = 0, hi = nt - 1;
      while (lo < hi) { const m = (lo + hi) >> 1; if (cdf[m] < x) lo = m + 1; else hi = m; }
      let u = r(), v = r();
      if (u + v > 1) { u = 1 - u; v = 1 - v; }
      const w = 1 - u - v, ia = vp[tri[lo * 3]], ib = vp[tri[lo * 3 + 1]], ic = vp[tri[lo * 3 + 2]];
      for (let c = 0; c < 3; c++) { out[i * 3 + c] = w * P[ia * 3 + c] + u * P[ib * 3 + c] + v * P[ic * 3 + c]; N[i * 3 + c] = triN[lo * 3 + c]; }
      sp[i] = prim[lo];
      floats.forEach((a, k) => { const z = a.size; for (let c = 0; c < z; c++) extra[k][i * z + c] = w * a.data[ia * z + c] + u * a.data[ib * z + c] + v * a.data[ic * z + c]; });
    }
    const g = Geometry.fromPositions(out);
    g.points.set('N', 'f32', 3, N);
    g.points.set('sourceprim', 'i32', 1, sp);
    floats.forEach((a, k) => g.points.set(a.name, 'f32', a.size, extra[k]));
    g.detail = structuredClone(src.detail);
    return g;
  },
};

// ------------------------------------------------------------------ copytopoints
function quatToMat(q) {
  const [x, y, z, w] = q, l = Math.hypot(x, y, z, w) || 1, a = x / l, b = y / l, c = z / l, d = w / l;
  return [1 - 2 * (b * b + c * c), 2 * (a * b - c * d), 2 * (a * c + b * d), 2 * (a * b + c * d), 1 - 2 * (a * a + c * c), 2 * (b * c - a * d), 2 * (a * c - b * d), 2 * (b * c + a * d), 1 - 2 * (a * a + b * b)];
}
function alignY(nx, ny, nz) {   // rotation taking +Y to (nx, ny, nz)
  const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
  if (ny < -0.999999) return [1, 0, 0, 0, -1, 0, 0, 0, -1];
  const k = 1 / (1 + ny);   // Rodrigues with axis Y x n
  return [ny + nz * nz * k, nx, -nx * nz * k, -nx, ny, -nz, -nx * nz * k, nz, ny + nx * nx * k];
}
const copytopoints = {
  name: 'copytopoints', version: 1, category: 'place',
  summary: 'A copy of the first input at every point of the second. Copies take the target points\' attributes (all of them by default) and get a copynum.',
  inputs: { min: 2, max: 2, doc: 'g.copytopoints(name, [shape, targetPoints], settings)' },
  settings: {
    align: { type: 'enum', values: ['auto', 'none', 'N', 'orient'], default: 'auto', doc: "How copies are turned: 'orient' uses a quaternion attribute (x, y, z, w); 'N' turns each copy's +Y to the point's N (so things stand on surfaces); 'none' never turns; 'auto' = orient if present, else none." },
    variant: { type: 'string', default: '', doc: "Copy one piece of the shape per target: the attribute (on the shape's points and the targets) whose value picks it, e.g. 'copynum' when the shapes were made by copytopoints. '' copies the whole shape." },
    targetAttribs: { type: 'strings', default: ['*'], doc: "Target point attributes copied onto the copies' points ('*' = all except P, N, orient, pscale, scale). [] for none." },
  },
  reads: ['target: P, orient?, N?, pscale?, scale?'], writes: ['P', 'copynum', '(target attribs)'],
  example: "g.copytopoints('rocks', [rock, spots], { align: 'N' })",
  pitfalls: ["Scattered points carry the surface normal N; with align 'N' copies stand perpendicular to slopes. Use 'none' to keep them upright."],
  cook(ctx, [shape, targets], s) {
    const tp = targets.pointCount, T = targets.P;
    const orient = targets.points.has('orient') ? targets.points.data('orient', { type: 'f32', size: 4 }) : null;
    const align = s.align === 'auto' ? (orient ? 'orient' : 'none') : s.align;
    if (align === 'orient' && !orient) ctx.fail('missing_attribute', "align 'orient' needs a point attribute orient (f32x4 quaternion) on the targets.");
    const N = align === 'N' ? targets.points.data('N', { type: 'f32', size: 3 }) : null;
    const pscale = targets.points.has('pscale') ? targets.points.data('pscale', { type: 'f32', size: 1 }) : null;
    const scale = targets.points.has('scale') ? targets.points.data('scale', { type: 'f32', size: 3 }) : null;
    const skip = new Set(['P', 'N', 'orient', 'pscale', 'scale']);
    const carry = [...targets.points.map.values()].filter(a => !skip.has(a.name) && (s.targetAttribs.includes('*') || s.targetAttribs.includes(a.name)));
    // with variant: the shape split by that attribute's value (on each prim's first point)
    let pieces = null, pick = null;
    if (s.variant) {
      for (const [geo, what] of [[shape, 'shape'], [targets, 'targets']]) if (!geo.points.has(s.variant)) ctx.fail('missing_attribute', `variant '${s.variant}' is not a point attribute of the ${what}.`, { hint: `Point attributes there: ${geo.points.names().join(', ')}.` });
      // (the shape's prims by that value, in order; a piece is made when a target first picks it, from its own prims alone,
      // its points through one map of the shape's points for them all, as subset would make it from masks of the shape's
      // size: the pieces together are the shape's prims, vertices and points once each, however many values there are)
      const sv = shape.points.data(s.variant), byVal = new Map();
      for (let p = 0; p < shape.primCount; p++) { const v = Math.round(sv[shape.vertPoint[shape.primStart[p]]]); if (!byVal.has(v)) byVal.set(v, []); byVal.get(v).push(p); }
      // (but every piece has its own copy of the shape's fields: counted before it is made)
      let fieldValues = 0;
      for (const f of shape.fields.values()) for (const d of f.layers.values()) fieldValues += d.length;
      const mem = fieldValues ? (ctx.reserve ? ctx : nodeMemory(ctx.limits, 'copytopoints')) : null;
      const remap = (ctx.alloc ? ctx : nodeMemory(ctx.limits, 'copytopoints')).alloc(Int32Array, shape.pointCount, "the shape's points' numbers in a piece").fill(-1);
      const piece = prims => {
        mem?.reserve(fieldValues, "a variant's copy of the shape's fields");
        const pts = [], vertIdx = [], starts = [0], closed = [];
        for (const p of prims) for (let k = shape.primStart[p]; k < shape.primStart[p + 1]; k++) { const i = shape.vertPoint[k]; if (remap[i] < 0) { remap[i] = 0; pts.push(i); } }
        pts.sort((a, b) => a - b);
        for (let k = 0; k < pts.length; k++) remap[pts[k]] = k;
        for (const p of prims) { closed.push(shape.primClosed[p]); for (let k = shape.primStart[p]; k < shape.primStart[p + 1]; k++) vertIdx.push(k); starts.push(vertIdx.length); }
        const g = new Geometry();
        g.setTopology(Uint32Array.from(starts), Uint32Array.from(vertIdx, k => remap[shape.vertPoint[k]]), Uint8Array.from(closed));
        g.points = shape.points.select(pts); g.verts = shape.verts.select(vertIdx); g.prims = shape.prims.select(prims);
        g.detail = structuredClone(shape.detail);
        for (const [k, f] of shape.fields) g.fields.set(k, f.clone());
        for (const i of pts) remap[i] = -1;
        return g;
      };
      pieces = new Map();
      const tv = targets.points.data(s.variant);
      pick = t => {
        const v = Math.round(tv[t]);
        let g = pieces.get(v);
        if (!g) {
          if (!byVal.has(v)) ctx.fail('setting_range', `Target ${t} asks for variant ${v}, which the shape does not have.`, { hint: `Variants in the shape: ${[...byVal.keys()].sort((a, b) => a - b).join(', ')}.` });
          pieces.set(v, g = piece(byVal.get(v)));
        }
        return g;
      };
    }
    // (every copy, and the merge of them all, held to the node's limits before the first is made: each copy's attributes,
    // field layers and frames, the characters of its str attributes, and the target's attributes carried to its points,
    // a str one's characters as many times as the copy has points)
    {
      const strChars = a => { let c = 0; if (a.type === 'str') for (const x of a.data) c += typeof x === 'string' ? x.length : 0; return c; };
      const size = g => {
        let values = 0, chars = 0;
        for (const t of [g.points, g.verts, g.prims]) for (const a of t.map.values()) { values += a.data.length; chars += strChars(a); }
        for (const f of g.fields.values()) for (const d of f.layers.values()) values += d.length;
        if (g.frames) { values += g.frames.times?.length ?? 0; for (const a of g.frames.attribs?.values() ?? []) values += a.data.length; }
        return { values, chars };
      };
      const per = new Map(), sz = g => { let z = per.get(g); if (!z) per.set(g, z = { points: g.pointCount, prims: g.primCount, vertices: g.vertCount, ...size(g) }); return z; };
      const plan = { points: 0, prims: 0, vertices: 0, values: 0, chars: 0 }, carried = carry.reduce((a, c) => a + c.size, 0), strs = carry.filter(a => a.type === 'str');
      for (let t = 0; t < tp; t++) {
        const z = sz(pick ? pick(t) : shape);
        plan.points += z.points; plan.prims += z.prims; plan.vertices += z.vertices; plan.values += z.values + z.points * (1 + carried) + z.prims;
        plan.chars += z.chars;
        for (const a of strs) for (let c = 0; c < a.size; c++) { const x = a.data[t * a.size + c]; plan.chars += z.points * (typeof x === 'string' ? x.length : 0); }
      }
      plannedFits(ctx.limits, plan, `copytopoints (${tp} copies)`);
    }
    const copies = [];
    for (let t = 0; t < tp; t++) {
      const g = (pick ? pick(t) : shape).clone(), P = g.pointCount ? g.P : new Float32Array(0), R = align === 'orient' ? quatToMat(orient.subarray(t * 4, t * 4 + 4)) : align === 'N' ? alignY(N[t * 3], N[t * 3 + 1], N[t * 3 + 2]) : null;
      const k = pscale ? pscale[t] : 1, sc = scale ? [scale[t * 3] * k, scale[t * 3 + 1] * k, scale[t * 3 + 2] * k] : [k, k, k];
      for (let i = 0; i < g.pointCount; i++) {
        let x = P[i * 3] * sc[0], y = P[i * 3 + 1] * sc[1], z = P[i * 3 + 2] * sc[2];
        if (R) { const rx = R[0] * x + R[1] * y + R[2] * z, ry = R[3] * x + R[4] * y + R[5] * z, rz = R[6] * x + R[7] * y + R[8] * z; x = rx; y = ry; z = rz; }
        P[i * 3] = x + T[t * 3]; P[i * 3 + 1] = y + T[t * 3 + 1]; P[i * 3 + 2] = z + T[t * 3 + 2];
      }
      if (R && g.points.has('N')) {
        const V = g.points.data('N');
        for (let i = 0; i < g.pointCount; i++) { const x = V[i * 3], y = V[i * 3 + 1], z = V[i * 3 + 2]; V[i * 3] = R[0] * x + R[1] * y + R[2] * z; V[i * 3 + 1] = R[3] * x + R[4] * y + R[5] * z; V[i * 3 + 2] = R[6] * x + R[7] * y + R[8] * z; }
      }
      g.points.add('copynum', 'i32', 1).data.fill(t);
      g.prims.add('copynum', 'i32', 1).data.fill(t);
      for (const a of carry) {
        if (g.points.has(a.name)) g.points.delete(a.name);
        const d = a.type === 'str' ? [] : new a.data.constructor(g.pointCount * a.size);
        for (let i = 0; i < g.pointCount; i++) for (let c = 0; c < a.size; c++) d[i * a.size + c] = a.data[t * a.size + c];
        g.points.set(a.name, a.type, a.size, d);
      }
      copies.push(g);
    }
    if (!copies.length) { const g = new Geometry(); return g; }
    return mergeAll(copies, ctx);
  },
};

// ------------------------------------------------------------------ sweep
const SWEEP_MAX_SIDES = 256;
const sweep = {
  name: 'sweep', version: 3, category: 'place',
  summary: 'A tube around every polyline. Radius from the point attribute radius (or pscale), else the setting. Frames are parallel-transported, so tubes do not twist.',
  inputs: { min: 1, max: 1 },
  settings: {
    radius: { type: 'number', default: 0.05, min: 0, doc: 'Used where points have no radius attribute.' },
    divisions: { type: 'int', default: 8, min: 3, max: SWEEP_MAX_SIDES, doc: 'Sides around the tube.' },
    caps: { type: 'bool', default: true, doc: 'Close both ends.' },
    seam: { type: 'bool', default: false, doc: 'Repeat the first column at the end of each ring, so curvev runs 0 to 1 without wrapping (for textures).' },
    sides: { type: 'numbers', default: [], doc: 'Sides by thickness: pairs [radius, sides, radius, sides, ...]; a curve whose radius (its prim radius, else its first point\'s) is at least a pair\'s radius gets that many sides (the largest such pair). Thin twigs get 3, a trunk 16, in one sweep.' },
  },
  reads: ['P', 'radius? (f32)'], writes: ['P', 'N', 'curveu (0 to 1 along)', 'curvev (0 to 1 around)', '(float point attribs of the curve)'],
  example: "g.sweep('branches', curves, { divisions: 10 })",
  cook(ctx, [src], s) {
    const P = src.P, rad = src.points.has('radius') ? src.points.data('radius', { type: 'f32', size: 1 }) : src.points.has('pscale') ? src.points.data('pscale', { type: 'f32', size: 1 }) : null;
    if (s.sides.length % 2) ctx.fail('setting_value', 'sides takes pairs: [radius, sides, radius, sides, ...].');
    const tiers = []; for (let k = 0; k < s.sides.length; k += 2) tiers.push([s.sides[k], Math.max(3, Math.round(s.sides[k + 1]))]);
    // (a tier's sides as many as divisions may be: every ring of every curve is made of them)
    for (const [r, d] of tiers) if (d > SWEEP_MAX_SIDES) ctx.fail('setting_range', `sides: ${d} sides for radius ${r} is more than ${SWEEP_MAX_SIDES}.`);
    tiers.sort((a, b) => a[0] - b[0]);
    const primRad = src.prims.has('radius') ? src.prims.data('radius') : null;
    const floats = [...src.points.map.values()].filter(a => a.type === 'f32' && !['P', 'N', 'curveu', 'curvev'].includes(a.name));
    // (every tube, and the merge of them, held to the node's limits before the first ring is made)
    {
      const plan = { points: 0, prims: 0, vertices: 0, values: 0 }, per = 8 + floats.reduce((a, f) => a + f.size, 0);
      for (let p = 0; p < src.primCount; p++) {
        const m = src.primStart[p + 1] - src.primStart[p];
        if (src.primClosed[p] || m < 2) continue;
        let D = s.divisions;
        if (tiers.length) { const r0 = primRad ? primRad[p] : rad ? rad[src.vertPoint[src.primStart[p]]] : s.radius; for (const [r, d] of tiers) if (r0 >= r) D = d; }
        const R = D + (s.seam ? 1 : 0), pts = m * R + (s.caps ? 2 : 0), prims = (m - 1) * D + (s.caps ? 2 * D : 0);
        plan.points += pts; plan.prims += prims; plan.vertices += (m - 1) * D * 4 + (s.caps ? 6 * D : 0); plan.values += pts * per + prims;
      }
      plannedFits(ctx.limits, plan, 'sweep');
    }
    // (a curve's points, copied into a plain array one curve at a time: the most one has, counted once)
    let most = 0; for (let p = 0; p < src.primCount; p++) if (!src.primClosed[p]) most = Math.max(most, src.primStart[p + 1] - src.primStart[p]);
    (ctx.alloc ? ctx : nodeMemory(ctx.limits, 'sweep')).reserve(2 * most, `a curve's points (a plain array: ${most}, the most one has)`);
    const parts = [];
    for (let p = 0; p < src.primCount; p++) {
      if (src.primClosed[p]) continue;
      const ids = Array.from(src.vertPoint.subarray(src.primStart[p], src.primStart[p + 1]));
      if (ids.length < 2) continue;
      let D = s.divisions;
      if (tiers.length) { const r0 = primRad ? primRad[p] : rad ? rad[ids[0]] : s.radius; for (const [r, d] of tiers) if (r0 >= r) D = d; }
      const m = ids.length, R = D + (s.seam ? 1 : 0), out = new Float32Array(m * R * 3), Nn = new Float32Array(m * R * 3), cu = new Float32Array(m * R), cv = new Float32Array(m * R);
      const pt = i => [P[ids[i] * 3], P[ids[i] * 3 + 1], P[ids[i] * 3 + 2]];
      const tan = i => { const a = pt(Math.max(0, i - 1)), b = pt(Math.min(m - 1, i + 1)), t = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l = Math.hypot(...t) || 1; return t.map(x => x / l); };
      let t0 = tan(0), ref = Math.abs(t0[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
      const norm = a => { const l = Math.hypot(...a) || 1; return a.map(x => x / l); };
      let u = norm(cross(t0, ref));
      let len = 0;
      const lens = [0];
      for (let i = 1; i < m; i++) { const a = pt(i - 1), b = pt(i); len += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]); lens.push(len); }
      for (let i = 0; i < m; i++) {
        const t = tan(i);
        if (i > 0) { const d = u[0] * t[0] + u[1] * t[1] + u[2] * t[2]; u = norm([u[0] - d * t[0], u[1] - d * t[1], u[2] - d * t[2]]); }   // parallel transport
        const w = cross(t, u), c = pt(i), r = rad ? rad[ids[i]] : s.radius;
        for (let k = 0; k < R; k++) {
          const a = 2 * Math.PI * (k % D) / D, ca = Math.cos(a), sa = Math.sin(a), j = (i * R + k) * 3;
          for (let q = 0; q < 3; q++) { const nq = u[q] * ca + w[q] * sa; Nn[j + q] = nq; out[j + q] = c[q] + nq * r; }
          cu[i * R + k] = len > 0 ? lens[i] / len : 0; cv[i * R + k] = k / D;
        }
      }
      const polys = [];
      for (let i = 0; i + 1 < m; i++) for (let k = 0; k < D; k++) { const k1 = s.seam ? k + 1 : (k + 1) % D; polys.push([i * R + k, i * R + k1, (i + 1) * R + k1, (i + 1) * R + k]); }
      const g = Geometry.fromPositions(out);
      if (s.caps) {
        const c0 = g.pointCount, c1 = c0 + 1, P2 = new Float32Array((m * R + 2) * 3);
        P2.set(out); P2.set(pt(0), c0 * 3); P2.set(pt(m - 1), c1 * 3);
        for (let k = 0; k < D; k++) { const k1 = s.seam ? k + 1 : (k + 1) % D; polys.push([c0, k1, k]); polys.push([c1, (m - 1) * R + k, (m - 1) * R + k1]); }
        const g2 = Geometry.fromPositions(P2), N2 = new Float32Array(P2.length), cu2 = new Float32Array(m * R + 2), cv2 = new Float32Array(m * R + 2);
        N2.set(Nn); const t0n = tan(0), t1n = tan(m - 1); N2.set(t0n.map(x => -x), c0 * 3); N2.set(t1n, c1 * 3);
        cu2.set(cu); cu2[c0] = 0; cu2[c1] = 1; cv2.set(cv);
        g2.points.set('N', 'f32', 3, N2); g2.points.set('curveu', 'f32', 1, cu2); g2.points.set('curvev', 'f32', 1, cv2);
        for (const a of floats) { const d = new Float32Array((m * R + 2) * a.size); for (let i = 0; i < m; i++) for (let k = 0; k < R; k++) for (let c = 0; c < a.size; c++) d[(i * R + k) * a.size + c] = a.data[ids[i] * a.size + c]; for (let c = 0; c < a.size; c++) { d[c0 * a.size + c] = a.data[ids[0] * a.size + c]; d[c1 * a.size + c] = a.data[ids[m - 1] * a.size + c]; } g2.points.set(a.name, 'f32', a.size, d); }
        g2.setPolys(polys);
        g2.prims.add('curve', 'i32', 1).data.fill(p);
        parts.push(g2);
        continue;
      }
      g.points.set('N', 'f32', 3, Nn); g.points.set('curveu', 'f32', 1, cu); g.points.set('curvev', 'f32', 1, cv);
      for (const a of floats) { const d = new Float32Array(m * R * a.size); for (let i = 0; i < m; i++) for (let k = 0; k < R; k++) for (let c = 0; c < a.size; c++) d[(i * R + k) * a.size + c] = a.data[ids[i] * a.size + c]; g.points.set(a.name, 'f32', a.size, d); }
      g.setPolys(polys);
      g.prims.add('curve', 'i32', 1).data.fill(p);
      parts.push(g);
    }
    if (!parts.length) ctx.fail('no_curves', 'sweep needs open polylines; the input has none.', { hint: 'Make curves with g.line(...) or a wrangle; closed polygons are surfaces, not curves.' });
    return mergeAll(parts, ctx);
  },
};

export default [scatter, copytopoints, sweep];
