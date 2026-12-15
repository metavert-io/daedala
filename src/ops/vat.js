// vat: an animation of a fixed mesh (any result with frames: cloth, rigid's bakeFps, a point cache made by code) baked into a
// vertex animation texture that a page plays on the GPU with daedala/nodes/vat, instead of running the simulation. Soft: each
// point's offset from its rest position and its normal per frame (16-bit over their box, half floats, or 8-bit; the normal
// octahedral in 8 + 8 bits, or with normals 'oct16' in a second texel at 16 + 16, for cloth that shades by its folds). Rigid:
// each piece's pivot and rotation per frame (found by fitting the best rigid motion to its points, Horn's method), so the
// pieces keep their shape exactly and the texture is a texel pair per piece, not per point.
import { Geometry, Field } from '../geo/geometry.js';
import { octPack, octPack16, floatToHalf, decodeRaw } from '../nodes/vat-core.js';
import { plannedFits } from '../geo/limits.js';

// connected parts: points joined by polygons (union-find); loose points are parts of their own
function connectedParts(g) {
  const n = g.pointCount, up = Int32Array.from({ length: n }, (_, i) => i);
  const root = i => { while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; } return i; };
  for (let p = 0; p < g.primCount; p++) { const a = g.primStart[p], b = g.primStart[p + 1]; for (let k = a + 1; k < b; k++) { const x = root(g.vertPoint[a]), y = root(g.vertPoint[k]); if (x !== y) up[x] = y; } }
  return Int32Array.from({ length: n }, (_, i) => root(i));
}
// area-weighted point normals of the polygons at positions P
function pointNormals(g, P) {
  const N = new Float32Array(g.pointCount * 3);
  for (let p = 0; p < g.primCount; p++) {
    const a = g.primStart[p], b = g.primStart[p + 1]; if (!g.primClosed[p] || b - a < 3) continue;
    const i0 = g.vertPoint[a];
    for (let k = a + 1; k + 1 < b; k++) {
      const i1 = g.vertPoint[k], i2 = g.vertPoint[k + 1];
      const ex = P[i1 * 3] - P[i0 * 3], ey = P[i1 * 3 + 1] - P[i0 * 3 + 1], ez = P[i1 * 3 + 2] - P[i0 * 3 + 2], fx = P[i2 * 3] - P[i0 * 3], fy = P[i2 * 3 + 1] - P[i0 * 3 + 1], fz = P[i2 * 3 + 2] - P[i0 * 3 + 2];
      const nx = ey * fz - ez * fy, ny = ez * fx - ex * fz, nz = ex * fy - ey * fx;
      for (const i of [i0, i1, i2]) { N[i * 3] += nx; N[i * 3 + 1] += ny; N[i * 3 + 2] += nz; }
    }
  }
  for (let i = 0; i < g.pointCount; i++) { const l = Math.hypot(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]); if (l > 0) { N[i * 3] /= l; N[i * 3 + 1] /= l; N[i * 3 + 2] /= l; } else N[i * 3 + 1] = 1; }
  return N;
}
// the rotation (a unit quaternion [x, y, z, w]) best taking points a (centred) onto points b (centred): Horn 1987, the top
// eigenvector of a symmetric 4 x 4 matrix (Jacobi)
export function fitRotation(a, b) {
  let Sxx = 0, Sxy = 0, Sxz = 0, Syx = 0, Syy = 0, Syz = 0, Szx = 0, Szy = 0, Szz = 0;
  for (let i = 0; i < a.length; i += 3) {
    Sxx += a[i] * b[i]; Sxy += a[i] * b[i + 1]; Sxz += a[i] * b[i + 2];
    Syx += a[i + 1] * b[i]; Syy += a[i + 1] * b[i + 1]; Syz += a[i + 1] * b[i + 2];
    Szx += a[i + 2] * b[i]; Szy += a[i + 2] * b[i + 1]; Szz += a[i + 2] * b[i + 2];
  }
  const M = [[Sxx + Syy + Szz, Syz - Szy, Szx - Sxz, Sxy - Syx], [Syz - Szy, Sxx - Syy - Szz, Sxy + Syx, Szx + Sxz], [Szx - Sxz, Sxy + Syx, -Sxx + Syy - Szz, Syz + Szy], [Sxy - Syx, Szx + Sxz, Syz + Szy, -Sxx - Syy + Szz]];
  const V = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
  for (let sweep = 0; sweep < 30; sweep++) {
    let off = 0; for (let p = 0; p < 4; p++) for (let q = p + 1; q < 4; q++) off += M[p][q] ** 2;
    if (off < 1e-24) break;
    for (let p = 0; p < 4; p++) for (let q = p + 1; q < 4; q++) {
      if (Math.abs(M[p][q]) < 1e-30) continue;
      const th = (M[q][q] - M[p][p]) / (2 * M[p][q]), t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 4; k++) { const mkp = M[k][p], mkq = M[k][q]; M[k][p] = c * mkp - s * mkq; M[k][q] = s * mkp + c * mkq; }
      for (let k = 0; k < 4; k++) { const mpk = M[p][k], mqk = M[q][k]; M[p][k] = c * mpk - s * mqk; M[q][k] = s * mpk + c * mqk; }
      for (let k = 0; k < 4; k++) { const vkp = V[k][p], vkq = V[k][q]; V[k][p] = c * vkp - s * vkq; V[k][q] = s * vkp + c * vkq; }
    }
  }
  let best = 0; for (let k = 1; k < 4; k++) if (M[k][k] > M[best][best]) best = k;
  const [w, x, y, z] = [V[0][best], V[1][best], V[2][best], V[3][best]], l = Math.hypot(w, x, y, z) || 1;
  return [x / l, y / l, z / l, w / l];
}
const qrot = (q, x, y, z) => {
  const [qx, qy, qz, qw] = q, tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
  return [x + qw * tx + (qy * tz - qz * ty), y + qw * ty + (qz * tx - qx * tz), z + qw * tz + (qx * ty - qy * tx)];
};

const vat = {
  name: 'vat', version: 1, category: 'export',
  summary: "Bake an animation of a fixed mesh (any result with frames: cloth, a rigid run's bakeFps, a point cache) into a vertex animation texture that pages play on the GPU (daedala/nodes/vat) instead of simulating: soft (each point's offset from rest and its normal per frame; 16-bit over their box, half floats, or 8-bit) or rigid (each piece's pivot and rotation per frame, fitted to its points, so pieces keep their shape; a texel pair per piece). Reports how far the playback is from the source.",
  inputs: { min: 1, max: 1, doc: 'A mesh with frames (frames.attribs P, and N if it has them): the polygons are the same in every frame.' },
  settings: {
    kind: { type: 'enum', values: ['auto', 'soft', 'rigid'], default: 'auto', doc: "'rigid' for debris, fractured pieces, falling limbs (each piece moves as one); 'soft' for cloth, deforming things; 'auto': rigid when every piece's points fit a rigid motion within tolerance, else soft." },
    piece: { type: 'string', default: '', doc: "Point attribute naming each point's piece (rigid); '': each connected part." },
    format: { type: 'enum', values: ['u16', 'half', 'u8'], default: 'u16', doc: "Soft offsets: 'u16' quantised to 16 bits over the box they span (even precision: span / 65535); 'half' half floats (exact near rest, coarser far off: big motions lose millimetres); 'u8' 8 bits (small motion such as sway: span / 255; normals 4 + 4 bits). Rigid is always 16-bit." },
    normals: { type: 'enum', values: ['oct8', 'oct16'], default: 'oct8', doc: "Soft: each frame's normals octahedral in 8 + 8 bits in the offset's texel ('oct8': about half a degree, which bands on smooth cloth under a light), or 16 + 16 bits in a second texel per point ('oct16': under a hundredth of a degree; the texture twice as wide). Not with format 'u8'." },
    rest: { type: 'enum', values: ['first', 'points'], default: 'first', doc: "The rest pose the mesh is drawn from: the first frame, or the input's own points (e.g. a sheet as it was laid out)." },
    range: { type: 'numbers', default: [], doc: 'Frames to keep [first, last] (indices; empty: all).' },
    every: { type: 'int', default: 1, min: 1, max: 1000, doc: 'Keep every n-th frame (the playback interpolates between them).' },
    loop: { type: 'enum', values: ['loop', 'clamp', 'pingpong'], default: 'loop', doc: "How the page plays past the end by default: 'loop' (wraps to the start: make the motion cyclic, or the jump shows), 'clamp' (holds the last frame: a crash, a fall), 'pingpong'." },
    width: { type: 'int', default: 2048, min: 2, max: 8192, doc: 'The texture\'s width in texels: a frame of more points (or piece pairs) runs on over several rows.' },
    tolerance: { type: 'number', default: 0.002, min: 0, doc: "kind 'auto': the largest distance (m) a piece's points may be from a rigid motion of it and still count as rigid." },
    name: { type: 'string', default: 'vat', doc: 'Name of the texture field.' },
  },
  reads: ['P', 'frames: P (and N)', 'polygons', '(piece attribute)'],
  writes: ['P, N: the rest pose', 'vatPiece, vatPivot (rigid: the point\'s piece and its pivot at rest)', "fields: <name> (kind 'atlas': the texture's r, g, b, a as integers, rows from the bottom; vatFromBake/writeVat turn it into the page's texture)", 'detail.vat: kind, format, normals, stride (texels a point), frames, fps, W, H, rowsPerFrame, count, lo, hi, loop, sphere, error { max, mean } (m, the playback against the source at every stored frame), normalError { max, mean } (degrees, soft), bytes'],
  example: "g.vat('banner_vat', banner, { format: 'u16', loop: 'loop' })  // banner: g.cloth(..., { bakeFps: 30 }); then writeVat(result, 'web/public/vat/banner')",
  pitfalls: [
    "The mesh must keep its points and polygons in every frame (no points born or dying): particles and liquids are caches (the cache op), not VATs.",
    "A looping VAT jumps from the last frame back to the first unless the motion is cyclic: bake a whole number of cycles of a periodic wind, or use clamp for a one-off (a crash, a fall).",
    "Texture height is frames x rows per frame and must stay within 8192: use every, range or a wider width for long or dense animations.",
    "Rigid needs pieces that really move rigidly (fracture + rigid): soft bodies forced into rigid are refused unless kind is 'rigid', which then fits each piece as best it can.",
    "half keeps fine motion exact but loses precision far from rest (about 1/2000 of the offset): u16 is even over the box.",
  ],
  cook(ctx, [src], s) {
    const n = src.pointCount, fr = src.frames, FP = fr?.attribs?.get('P');
    if (!FP) ctx.fail('missing_frames', 'The vat op needs a result with frames (frames.attribs P).', { hint: "Bake frames into the input: cloth or rigid with bakeFps, or code that returns frames. A single pose needs no VAT." });
    const total = FP.data.length / (n * 3);
    let first = 0, last = total - 1;
    if (s.range.length) { if (s.range.length !== 2) ctx.fail('setting_type', `range must be [first, last], got ${JSON.stringify(s.range)}.`); [first, last] = s.range.map(v => Math.round(v)); if (!(first >= 0 && last < total && last > first)) ctx.fail('setting_range', `range ${JSON.stringify(s.range)} is outside the ${total} frames.`); }
    const keep = []; for (let k = first; k <= last; k += s.every) keep.push(k);
    const F = keep.length, fps = (fr.fps ?? 30) / s.every;
    const frameP = k => FP.data.subarray(k * n * 3, (k + 1) * n * 3), FN = fr.attribs.get('N');
    const rest = ctx.alloc(Float32Array, n * 3, 'the rest pose'); rest.set(s.rest === 'points' ? src.P : frameP(keep[0]));
    // pieces and whether they move rigidly (each point's piece: two arrays of connected parts, or none, then its piece's key
    // in a plain array and its index; every piece's points in plain arrays)
    if (!s.piece) ctx.reserve(2 * n, "the connected parts' arrays");
    ctx.reserve(4 * n, "the points' pieces and the pieces' points (plain arrays)");
    let pid = null;
    if (s.piece) { if (!src.points.has(s.piece)) ctx.fail('missing_attribute', `vat groups points into pieces by '${s.piece}', which the input does not have.`, { hint: `Point attributes: ${src.points.names().join(', ')}.` }); pid = Array.from(src.points.data(s.piece), v => Math.round(v)); }
    else pid = Array.from(connectedParts(src));
    const ids = new Map(); for (const k of pid) if (!ids.has(k)) ids.set(k, ids.size);
    const pieceOf = ctx.alloc(Int32Array, n, "the points' pieces"), np = ids.size;
    pid.forEach((k, i) => { pieceOf[i] = ids.get(k); });
    const members = ctx.alloc(Array, np, "the pieces' lists"); for (let p = 0; p < np; p++) members[p] = [];
    for (let i = 0; i < n; i++) members[pieceOf[i]].push(i);
    let kind = s.kind, fit = null;
    if (kind !== 'soft' && np >= 1) {
      // per piece: pivot at rest (centroid), and per frame its centroid and rotation (Float64: two values a number, every
      // piece in every frame kept); the worst point's miss
      const c0 = ctx.alloc(Float32Array, np * 3, "the pieces' pivots"), local = members.map(() => null);
      ctx.reserve(6 * n, "the pieces' points about their pivots");
      // (and a piece's points about its centre in a frame, one piece at a time: the largest piece's, once)
      let most = 0; for (const idx of members) most = Math.max(most, idx.length);
      ctx.reserve(6 * most, "a piece's points about its centre in a frame");
      const C = ctx.alloc(Float64Array, F * np * 3, `the pieces' centres (${np} pieces in ${F} frames)`), Q = ctx.alloc(Float64Array, F * np * 4, `the pieces' rotations (${np} pieces in ${F} frames)`);
      members.forEach((idx, p) => {
        for (const i of idx) for (let c = 0; c < 3; c++) c0[p * 3 + c] += rest[i * 3 + c] / idx.length;
        local[p] = Float64Array.from(idx.flatMap(i => [rest[i * 3] - c0[p * 3], rest[i * 3 + 1] - c0[p * 3 + 1], rest[i * 3 + 2] - c0[p * 3 + 2]]));
      });
      let worst = 0;
      keep.forEach((k, f) => {
        const Pf = frameP(k);
        members.forEach((idx, p) => {
          const cf = [0, 0, 0]; for (const i of idx) for (let c = 0; c < 3; c++) cf[c] += Pf[i * 3 + c] / idx.length;
          const b = Float64Array.from(idx.flatMap(i => [Pf[i * 3] - cf[0], Pf[i * 3 + 1] - cf[1], Pf[i * 3 + 2] - cf[2]]));
          let q = fitRotation(local[p], b);
          // (continuous through the frames, so the playback's blend between two frames turns the short way)
          if (f > 0) { const o = (f - 1) * np * 4 + p * 4; if (q[0] * Q[o] + q[1] * Q[o + 1] + q[2] * Q[o + 2] + q[3] * Q[o + 3] < 0) q = q.map(v => -v); }
          C.set(cf, f * np * 3 + p * 3); Q.set(q, f * np * 4 + p * 4);
          idx.forEach((i, j) => { const r = qrot(q, local[p][j * 3], local[p][j * 3 + 1], local[p][j * 3 + 2]); worst = Math.max(worst, Math.hypot(r[0] + cf[0] - Pf[i * 3], r[1] + cf[1] - Pf[i * 3 + 1], r[2] + cf[2] - Pf[i * 3 + 2])); });
        });
      });
      if (kind === 'rigid' || (worst <= s.tolerance && np > 1)) { kind = 'rigid'; fit = { c0, C, Q, worst }; }
      else kind = 'soft';
    }
    // the texture (soft with 16-bit normals: two texels a point, the offset's and the normal's)
    if (kind === 'soft' && s.normals === 'oct16' && s.format === 'u8') ctx.fail('setting_range', "normals 'oct16' needs format 'u16' or 'half': 8-bit texels cannot hold them.");
    const stride = kind === 'soft' && s.normals === 'oct16' ? 2 : 1;
    const count = kind === 'rigid' ? np * 2 : n * stride;
    let W = Math.min(s.width, Math.max(1, count)); if (kind === 'rigid' && W % 2) W += 1;
    const rpf = Math.ceil(count / W), H = F * rpf;
    if (H > 8192) ctx.fail('too_big', `The texture would be ${W} x ${H} texels; pages can take 8192 at most.`, { hint: `Keep fewer frames (every: ${Math.ceil(H / 8192) * s.every}, or range) or widen it (width up to 8192).` });
    // what the node comes out with (the input's attributes, the texture as a field of four layers, the rest pose's normals if
    // the input has none, the pieces' attributes), held to the node's limits before the texture is made; then the texture
    // itself, the normals worked out from the polygons (with none in the frames), the points' new attributes and the field's
    // layers, counted as they are made
    let held = 0; for (const t of [src.points, src.verts, src.prims]) for (const a of t.map.values()) held += a.data.length;
    plannedFits(ctx.limits, { values: held + 4 * W * H + (src.points.has('N') ? 0 : 3 * n) + (kind === 'rigid' ? 4 * n : 0) }, `vat (a texture of ${W} x ${H} texels, four channels)`);
    const format = kind === 'rigid' ? 'u16' : s.format, Qm = format === 'u8' ? 255 : 65535;
    const tex = ctx.alloc(format === 'u8' ? Uint8Array : Uint16Array, W * H * 4, `the texture (${W} x ${H} texels)`);
    if (!FN) ctx.reserve(6 * n, "the normals worked out from the polygons (a frame's at a time, and the rest pose's)");
    const put = (kk, f, v) => { const x = kk % W, y = f * rpf + Math.floor(kk / W); tex.set(v, (y * W + x) * 4); };
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], qz = (v, c) => Math.round(Math.min(1, Math.max(0, (v - lo[c]) / (hi[c] - lo[c]))) * Qm);
    if (kind === 'rigid') {
      const { C, Q } = fit;
      for (let i = 0; i < C.length; i++) { const c = i % 3; lo[c] = Math.min(lo[c], C[i]); hi[c] = Math.max(hi[c], C[i]); }
      for (let c = 0; c < 3; c++) if (!(hi[c] - lo[c] > 1e-6)) { lo[c] -= 5e-7; hi[c] += 5e-7; }
      for (let f = 0; f < F; f++) for (let p = 0; p < np; p++) {
        const o3 = f * np * 3 + p * 3, o4 = f * np * 4 + p * 4;
        put(p * 2, f, [qz(C[o3], 0), qz(C[o3 + 1], 1), qz(C[o3 + 2], 2), 0]);
        put(p * 2 + 1, f, [0, 1, 2, 3].map(c => Math.round((Q[o4 + c] * 0.5 + 0.5) * 65535)));
      }
    } else {
      for (const k of keep) { const Pf = frameP(k); for (let i = 0; i < n * 3; i++) { const c = i % 3, o = Pf[i] - rest[i]; lo[c] = Math.min(lo[c], o); hi[c] = Math.max(hi[c], o); } }
      for (let c = 0; c < 3; c++) if (!(hi[c] - lo[c] > 1e-6)) { lo[c] -= 5e-7; hi[c] += 5e-7; }
      const nb = format === 'u8' ? 4 : 8;
      keep.forEach((k, f) => {
        const Pf = frameP(k), Nf = FN ? FN.data.subarray(k * n * 3, (k + 1) * n * 3) : pointNormals(src, Pf);
        for (let i = 0; i < n; i++) {
          const o = [0, 1, 2].map(c => Pf[i * 3 + c] - rest[i * 3 + c]), nrm = [Nf[i * 3], Nf[i * 3 + 1], Nf[i * 3 + 2]], w = stride === 2 ? 0 : octPack(nrm, nb);
          put(i * stride, f, format === 'half' ? [floatToHalf(o[0]), floatToHalf(o[1]), floatToHalf(o[2]), w] : [qz(o[0], 0), qz(o[1], 1), qz(o[2], 2), w]);
          if (stride === 2) put(i * 2 + 1, f, [...octPack16(nrm), 0, 0]);
        }
      });
    }
    // the result: the rest pose, the texture as a field, the manifest
    if (!src.points.has('N')) ctx.reserve(3 * n, "the rest pose's normals");
    if (kind === 'rigid') ctx.reserve(4 * n, "the points' pieces and pivots");
    // (the input's frames are copied with it, then dropped)
    ctx.reserve(fr.times?.length ?? 0, "the input's frames' times, copied");
    for (const a of fr.attribs.values()) ctx.reserve(a.data.length, "the input's frames, copied");
    const g = src.clone(); g.frames = null;
    g.P.set(rest);
    const restN = kind === 'rigid' ? (src.points.has('N') && s.rest === 'points' ? src.points.data('N', { type: 'f32', size: 3 }) : (FN ? FN.data.subarray(keep[0] * n * 3, (keep[0] + 1) * n * 3) : pointNormals(src, rest))) : (FN ? FN.data.subarray(keep[0] * n * 3, (keep[0] + 1) * n * 3) : pointNormals(src, rest));
    (g.points.has('N') ? g.points.data('N') : g.points.add('N', 'f32', 3).data).set(restN);
    if (kind === 'rigid') {
      const P2 = g.points.add('vatPiece', 'f32', 1).data, PV = g.points.add('vatPivot', 'f32', 3).data;
      for (let i = 0; i < n; i++) { P2[i] = pieceOf[i]; PV.set(fit.c0.subarray(pieceOf[i] * 3, pieceOf[i] * 3 + 3), i * 3); }
    }
    const field = new Field({ kind: 'atlas', dims: [W, H], origin: [0, 0, 0], dx: 1 });
    const L = ['r', 'g', 'b', 'a'].map(k => { const a = ctx.alloc(Float32Array, W * H, `the texture field's ${k} layer`); field.setLayer(k, a); return a; });
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const o = (y * W + x) * 4, i = (H - 1 - y) * W + x; for (let c = 0; c < 4; c++) L[c][i] = tex[o + c]; }
    g.fields.set(s.name, field);
    // the whole reach of the animation
    const blo = [Infinity, Infinity, Infinity], bhi = [-Infinity, -Infinity, -Infinity];
    for (const k of keep) { const Pf = frameP(k); for (let i = 0; i < n * 3; i++) { const c = i % 3; blo[c] = Math.min(blo[c], Pf[i]); bhi[c] = Math.max(bhi[c], Pf[i]); } }
    const sc = blo.map((v, c) => (v + bhi[c]) / 2), sr = Math.hypot(...bhi.map((v, c) => v - blo[c])) / 2;
    const r7 = v => +v.toPrecision(7);
    g.detail.vat = { field: s.name, kind, format, normals: kind === 'soft' ? s.normals : 'rigid', stride, frames: F, fps, W, H, rowsPerFrame: rpf, count: kind === 'rigid' ? np : n, points: n, pieces: np, lo: lo.map(r7), hi: hi.map(r7), loop: s.loop, sphere: { center: sc.map(r7), radius: r7(sr) }, bytes: tex.byteLength };
    // how far the playback is from the source, at every stored frame (as the GPU decodes it)
    const raw = { manifest: g.detail.vat, data: tex, P: rest, N: g.points.data('N'), piece: kind === 'rigid' ? g.points.data('vatPiece') : null, pivot: kind === 'rigid' ? g.points.data('vatPivot') : null };
    let max = 0, sum = 0, nmax = 0, nsum = 0;
    keep.forEach((k, f) => {
      const Pf = frameP(k), Nf = kind === 'soft' ? (FN ? FN.data.subarray(k * n * 3, (k + 1) * n * 3) : pointNormals(src, Pf)) : null;
      for (let i = 0; i < n; i++) {
        const dec = decodeRaw(raw, i, f / fps + 1e-7, { loop: 'clamp' }), d = dec.P, e = Math.hypot(d[0] - Pf[i * 3], d[1] - Pf[i * 3 + 1], d[2] - Pf[i * 3 + 2]); max = Math.max(max, e); sum += e;
        if (Nf) { const c = Math.min(1, dec.N[0] * Nf[i * 3] + dec.N[1] * Nf[i * 3 + 1] + dec.N[2] * Nf[i * 3 + 2]), a = Math.acos(c) * 180 / Math.PI; nmax = Math.max(nmax, a); nsum += a; }
      }
    });
    g.detail.vat.error = { max: +max.toPrecision(4), mean: +(sum / (F * n)).toPrecision(4), ...(fit ? { rigidFit: +fit.worst.toPrecision(4) } : {}) };
    if (kind === 'soft') g.detail.vat.normalError = { max: +nmax.toPrecision(4), mean: +(nsum / (F * n)).toPrecision(4) };
    return g;
  },
};

export default [vat];
