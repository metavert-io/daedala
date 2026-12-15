// rockface: the steep faces of a height field as a 3D mesh, with what a height field cannot hold: ledges where the rock's
// beds stand out, roofs and overhangs where a bed above juts past a weaker one below, cracks and gullies down its joints.
// The rock is a signed-distance field over a box: the ground's own distance (its height above the ground times the cosine of
// its slope: exact for a plane, good near the surface) less a displacement that grows with the slope (none on gentle ground,
// all of it on faces), made of
//   bedding: planes dipping `dip` deg toward `dipDir`, thick and thin beds (log-normal about `spacing` m, spread `vary`),
//     folded gently; each bed stands out toward its top by up to `ledge` m (more for thick beds: a bench above, a riser to
//     the next) or, for a share `roofs` of them, toward its bottom (a roof over the bed below); thin weak beds weather back
//     into notches; the rest stay flush;
//   faults: sets of steep planes; the rock between two faults is one block, its beds shifted by its own throw, and crushed
//     rock along some faults weathers into grooves;
//   joints: sets of planes (strike, dip, spacing), cut in as grooves `width` wide and `depth` deep where they open (a share
//     of them), the deepest gullies where they are widest;
//   roughness: fBm noise of `rough` m at `roughScale`.
// The surface is extracted by surface nets (one vertex per cell the surface crosses, at the mean of its edge crossings; a quad
// across every crossed edge), wound outward, with normals from the field's gradient. Within `margin` of the box's sides the
// displacement fades out, so the mesh meets the ground it stands on. Draw the ground sunk by the field's faceSink layer under
// it (the mesh's cuts go no deeper than sink), so the mesh is in front.
import { Geometry } from '../geo/geometry.js';
import { pickField } from './code.js';
import { fbm3 } from '../rand.js';
import { GEO_LIMITS, nodeMemory, overLimit, plannedFits } from '../geo/limits.js';
import * as SH from './shapes.js';

const RAD = Math.PI / 180;
const unit = v => { const l = Math.hypot(...v) || 1; return v.map(c => c / l); };
// a plane's normal from its strike (deg, the direction of its horizontal line, from +x toward +z) and dip (deg from level)
const planeNormal = (strike, dip) => { const s = strike * RAD, d = dip * RAD, dirDip = s + Math.PI / 2; return unit([Math.sin(d) * Math.cos(dirDip), Math.cos(d), Math.sin(d) * Math.sin(dirDip)]); };
const hash = (k, seed) => { let h = (Math.imul(k | 0, 0x27d4eb2d) ^ Math.imul(seed | 0, 0x165667b1)) >>> 0; h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0; h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0; return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };

export function rockDisplacement(o) {
  const S = o.strata, nb = planeNormal((S.dipDir ?? 0) - 90, S.dip ?? 20), J = (o.joints ?? []).map(j => ({ ...j, n: planeNormal(j.strike, j.dip ?? 85) }));
  const F = (o.faults ?? []).map(f => ({ ...f, n: planeNormal(f.strike, f.dip ?? 75) }));
  // thick and thin beds: in packets of `packet` beds (spacing x packet m), each bed's share of its packet log-normal with
  // spread `vary` (0: every bed `spacing` thick); the packets' boundaries cached
  const vary = S.vary ?? 0, per = Math.max(1, Math.round(S.packet ?? 6)), PK = S.spacing * per, cache = new Map();
  const packet = k => {
    let b = cache.get(k); if (b) return b;
    const w = []; let t = 0;
    for (let j = 0; j < per; j++) { const id = k * per + j, gs = Math.sqrt(-2 * Math.log(1 - 0.999 * hash(id, o.seed + 3))) * Math.cos(2 * Math.PI * hash(id, o.seed + 4)), x = Math.exp(vary * 0.9 * gs); w.push(x); t += x; }
    b = [0]; let c = 0; for (const x of w) { c += x / t; b.push(c); } b[per] = 1;
    if (cache.size > 4096) cache.clear(); cache.set(k, b); return b;
  };
  return (x, y, z) => {
    // the beds' height: along the bedding normal, warped a little (and folded gently over a few hundred metres when varied)
    let hgt = x * nb[0] + y * nb[1] + z * nb[2] + fbm3(x / 60, y / 60, z / 60, { seed: o.seed + 11, octaves: 3 }) * S.spacing * 0.6;
    if (vary > 0) hgt += fbm3(x / 220, y / 220, z / 220, { seed: o.seed + 12, octaves: 2 }) * S.spacing * 2.5 * vary;
    // faults: the rock between two faults of a set is one block, its beds shifted by its own throw; crushed rock along a
    // fault where it opens (a groove)
    let out = 0, crack = 0;
    for (let i = 0; i < F.length; i++) {
      const f = F[i], q = (x * f.n[0] + y * f.n[1] + z * f.n[2] + fbm3(x / 90, y / 90, z / 90, { seed: o.seed + 93 + i, octaves: 2 }) * f.spacing * 0.25) / f.spacing, k = Math.floor(q);
      hgt += (hash(k, o.seed + 95 + i * 7) - 0.5) * 2 * (f.throw ?? 6);
      const dist = Math.min(q - k, k + 1 - q) * f.spacing, w = f.width ?? 1.5;
      if (dist < w && hash(Math.round(q), o.seed + 97 + i * 7) < (f.open ?? 0.6)) { const g = 1 - dist / w; out -= (f.depth ?? 2) * g * g * (3 - 2 * g); crack = Math.max(crack, g); }
    }
    // which bed, how far up it, how thick
    let bed, fz, thick;
    if (vary > 0) { const pk = Math.floor(hgt / PK), u = hgt / PK - pk, b = packet(pk); let j = 0; while (j + 1 < per && b[j + 1] <= u) j++; bed = pk * per + j; thick = (b[j + 1] - b[j]) * PK; fz = (u - b[j]) / Math.max(1e-6, b[j + 1] - b[j]); }
    else { const ph = hgt / S.spacing; bed = Math.floor(ph); fz = ph - bed; thick = S.spacing; }
    const hb = hash(bed, o.seed);
    let ledge = 0;
    if (hb < S.open) {
      // (how far it stands out varies along it, from nothing to all of it, so ledges come and go; thick beds stand out more)
      const vr = Math.max(0, fbm3(x / 45, bed * 3.7, z / 45, { seed: o.seed + 81, octaves: 2 }) * 1.6 + 0.6);
      const roof = hash(bed, o.seed + 1) < S.roofs, amt = S.ledge * (0.5 + 0.5 * hash(bed, o.seed + 2)) * Math.min(1, vr) * Math.min(1.6, Math.sqrt(thick / S.spacing));
      // a ledge: the bed swells toward its top, then the next starts back (a bench); a roof: it juts at its bottom
      const prof = roof ? (1 - fz) ** 6 : fz ** 2.2;
      out += amt * prof; ledge = roof ? 0 : prof;
    } else if (vary > 0 && thick < 0.6 * S.spacing) {
      // a thin weak bed between stronger ones weathers back: a notch
      out -= S.ledge * 0.35 * Math.sin(Math.PI * fz);
    }
    // joints: grooves where they open
    for (const j of J) {
      const q = (x * j.n[0] + y * j.n[1] + z * j.n[2] + fbm3(x / 40, y / 40, z / 40, { seed: o.seed + 21, octaves: 2 }) * j.spacing * 0.3) / j.spacing, k = Math.round(q), dist = Math.abs(q - k) * j.spacing;
      const hj = hash(k, o.seed + 31 + j.spacing | 0);
      // (a joint opens in stretches, not end to end: where along it, by a coordinate in its own plane)
      const tx = -j.n[2], tz = j.n[0], along = (x * tx + z * tz) / (j.segment ?? 35) + fbm3(x / 50, y / 50, z / 50, { seed: o.seed + 61, octaves: 2 }) * 1.5;
      const seg = hash(Math.floor(along) * 7919 + Math.floor(y / ((j.segment ?? 35) * 1.3)) * 104729 + k, o.seed + 71);
      if (hj < (j.open ?? 0.5) && seg < (j.stretch ?? 0.45)) {
        const w = j.width * (0.6 + 0.8 * hash(k, o.seed + 41)), g = Math.max(0, 1 - dist / w);
        const c = j.depth * (0.5 + 0.5 * hj / (j.open ?? 0.5)) * g * g * (3 - 2 * g);
        out -= c; crack = Math.max(crack, g);
      }
    }
    out += o.rough * fbm3(x / o.roughScale, y / o.roughScale, z / o.roughScale, { seed: o.seed + 51, octaves: 4 });
    return [out, ledge, crack, fz];
  };
}

const rockface = {
  name: 'rockface', version: 3, category: 'make',
  summary: 'The steep faces of a height field as a 3D mesh from a signed-distance field: ledges where its beds stand out, roofs and overhangs, cracks and gullies down its joint sets, rough rock; extracted by surface nets, meeting the ground at the box\'s sides. Points carry N, ledge, overhang, crack, bed (0..1 up each bed), steep, and the field a faceSink layer (sink the ground under the mesh by it).',
  inputs: { min: 1, max: 1, doc: "A height field ('height' layer: the ground)." },
  settings: {
    field: { type: 'string', default: '', doc: 'Which field (default: the only one).' },
    box: { type: 'array', check: SH.shaped(SH.listOf(SH.vec(3), 2, 2)), required: true, doc: 'The box [[x0, y0, z0], [x1, y1, z1]] (m) the face is made in.' },
    dx: { type: 'number', default: 1, min: 0.05, doc: 'Cell size (m). Memory grows with (size / dx)^3.' },
    steep: { type: 'vec2', default: [35, 55], doc: 'The displacement grows from none at the first slope (deg) to all of it at the second.' },
    strata: { type: 'object', check: SH.shaped(SH.obj({ dip: SH.num(-360, 360), dipDir: SH.num(-720, 720), spacing: SH.num(0.05, 1e4), ledge: SH.num(0, 1e4), open: SH.num(0, 1), roofs: SH.num(0, 1), vary: SH.num(0, 1), packet: SH.num(1, 1000) })), default: { dip: 20, dipDir: 0, spacing: 6, ledge: 1.2, open: 0.45, roofs: 0.25, vary: 0.7, packet: 6 }, doc: 'Bedding: { dip (deg), dipDir (deg, the way it dips, from +x toward +z), spacing (m, the mean bed), ledge (m a bed stands out), open (share of beds that do), roofs (share of those that jut at the bottom), vary (0..1: thick and thin beds, log-normal; with it the beds fold gently and thin weak beds weather back; 0 every bed spacing thick), packet (beds per packet the thicknesses share, 6) }.' },
    joints: { type: 'array', check: SH.shaped(SH.listOf(SH.obj({ strike: SH.num(-720, 720), dip: SH.num(-360, 360), spacing: SH.num(0.05, 1e5), width: SH.num(0, 1e4), depth: SH.num(0, 1e4), open: SH.num(0, 1), segment: SH.num(0.1, 1e6), stretch: SH.num(0, 1) }), 16)), default: [{ strike: 0, dip: 85, spacing: 14, width: 0.8, depth: 2, open: 0.5 }, { strike: 90, dip: 80, spacing: 19, width: 1.2, depth: 2.5, open: 0.4 }], doc: 'Joint sets: [{ strike (deg), dip (deg), spacing (m), width (m), depth (m), open (share that open), segment (m: the stretches a joint opens in, 35), stretch (share of stretches open, 0.45) }].' },
    faults: { type: 'array', check: SH.shaped(SH.listOf(SH.obj({ strike: SH.num(-720, 720), dip: SH.num(-360, 360), spacing: SH.num(0.5, 1e6), throw: SH.num(0, 1e4), width: SH.num(0, 1e4), depth: SH.num(0, 1e4), open: SH.num(0, 1) }), 16)), default: [], doc: 'Fault sets: [{ strike (deg), dip (deg, 75), spacing (m between faults), throw (m: the beds of each block between two faults shifted by up to this, either way), width (m, 1.5), depth (m, 2), open (share of faults with crushed rock along them, a groove, 0.6) }].' },
    rough: { type: 'number', default: 0.7, min: 0, doc: 'Roughness (m).' },
    roughScale: { type: 'number', default: 5, min: 0.1, doc: 'Its scale (m).' },
    sink: { type: 'number', default: 3, min: 0, doc: 'Cuts go no deeper than this (m); the faceSink layer says how far to sink the ground under the face.' },
    margin: { type: 'number', default: 20, min: 0, doc: 'The displacement fades out within this of the box\'s sides (m).' },
    mask: { type: 'string', default: '', doc: 'A layer of the field that turns the relief off where it is above maskAbove (e.g. \'ice\': no rock relief on a glacier); the mesh there is the ground itself (its point steep is 0, and nothing is sunk).' },
    maskAbove: { type: 'number', default: 1, min: 0, doc: 'The mask\'s level: the relief fades out from half of it to twice it.' },
    smooth: { type: 'int', default: 2, min: 0, max: 10, doc: 'Passes of Taubin smoothing over the extracted surface (no shrinking): takes out the small steps surface nets leave along the grid; 0 for none.' },
    seed: { type: 'int', default: 1 },
  },
  reads: ['field: height', 'field: mask?'],
  writes: ['polygons (triangles) wound outward; point N, ledge (0..1, a bench\'s top), overhang (0..1, facing down), crack (0..1, in a joint), bed (0..1 up its bed), steep (0..1)', 'field: faceSink (m)', 'detail.rockface: cells, triangles, area (m^2), overhangArea (m^2 facing below level), ledgeArea, maxOut, maxIn (m, the displacement\'s range)'],
  example: "g.rockface('headwall', ground, { box: [[-200, 3100, 600], [400, 3550, 1000]], dx: 1.25, strata: { dip: 25, dipDir: 90, spacing: 7, ledge: 1.5, open: 0.5, roofs: 0.3 } })",
  pitfalls: ['Memory and time grow with the box over dx cubed: a 400 m cube at 1.25 m is 33 million cells.', 'The ground\'s distance is its height above the ground times the cosine of the slope: exact for planes, rounder on sharp crests; give crests a few cells of margin.', 'Draw the ground sunk by faceSink under the mesh, or the ground shows through the cuts.'],
  cook: async (ctx, [src], s) => {
    const g = new Geometry(), out = src.clone(), [, f] = pickField(ctx, out, s.field);
    if (!f.layers.has('height')) ctx.fail('missing_layer', "rockface needs the field's 'height' layer.");
    const [[bx0, by0, bz0], [bx1, by1, bz1]] = s.box, dx = s.dx;
    const nx = Math.round((bx1 - bx0) / dx) + 1, ny = Math.round((by1 - by0) / dx) + 1, nz = Math.round((bz1 - bz0) / dx) + 1, NC = nx * ny * nz;
    if (NC > 6e7) ctx.fail('too_big', `The box is ${NC} cells.`, { hint: 'Raise dx or shrink the box.' });
    // (the box's distance field and its columns' ground, slope and weight: held to the node's limits before they are made)
    plannedFits(ctx.limits, { values: NC + 3 * nx * nz }, `rockface (${nx} x ${ny} x ${nz} cells)`);
    const H = f.layer('height'), [fnx, fnz] = f.dims, fdx = f.dx, fox = f.origin[0], foz = f.origin[2];
    // (the ground by Catmull-Rom between its samples, as a page draws it: bilinear leaves creases along the grid's cells that
    // the face mesh would show as gridded patches)
    const crW = t => [((-t + 2) * t - 1) * t / 2, ((t * 3 - 5) * t * t + 2) / 2, ((t * -3 + 4) * t + 1) * t / 2, (t - 1) * t * t / 2];
    const hAt = (x, z) => { const fx = Math.max(0, Math.min(fnx - 1.0001, (x - fox) / fdx - 0.5)), fz = Math.max(0, Math.min(fnz - 1.0001, (z - foz) / fdx - 0.5)), i = Math.floor(fx), k = Math.floor(fz), wx = crW(fx - i), wz = crW(fz - k); let s2 = 0; for (let b = 0; b < 4; b++) { const kk = Math.min(fnz - 1, Math.max(0, k + b - 1)); let r = 0; for (let a = 0; a < 4; a++) r += H[kk * fnx + Math.min(fnx - 1, Math.max(0, i + a - 1))] * wx[a]; s2 += r * wz[b]; } return s2; };
    // (mask: a layer of the field, e.g. 'ice': no rock relief where it is above maskAbove, fading in from half of it)
    const MK = s.mask ? (f.layers.has(s.mask) ? f.layer(s.mask) : ctx.fail('missing_layer', `mask names '${s.mask}', which the field does not have.`)) : null;
    const mAt = (x, z) => { const fx = Math.max(0, Math.min(fnx - 1.0001, (x - fox) / fdx - 0.5)), fz = Math.max(0, Math.min(fnz - 1.0001, (z - foz) / fdx - 0.5)), i = Math.floor(fx), k = Math.floor(fz), u = fx - i, v = fz - k, c = k * fnx + i; return (MK[c] * (1 - u) + MK[c + 1] * u) * (1 - v) + (MK[c + fnx] * (1 - u) + MK[c + fnx + 1] * u) * v; };
    const disp = rockDisplacement({ ...s, strata: { dip: 20, dipDir: 0, spacing: 6, ledge: 1.2, open: 0.45, roofs: 0.25, vary: 0.7, packet: 6, ...s.strata } });
    const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    // per column: the ground, its slope's cosine, and how much displacement it takes (the working arrays, these, the box's
    // distances, the smoothing's and the points' attributes, on the node's account)
    const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'rockface');
    const colH = mem.alloc(Float32Array, nx * nz, "the columns' ground"), colC = mem.alloc(Float32Array, nx * nz, "the columns' slopes"), colW = mem.alloc(Float32Array, nx * nz, "the columns' weights");
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
      const x = bx0 + i * dx, z = bz0 + k * dx, e = Math.max(dx, fdx * 0.5), gx = (hAt(x + e, z) - hAt(x - e, z)) / (2 * e), gz = (hAt(x, z + e) - hAt(x, z - e)) / (2 * e);
      const sl = Math.atan(Math.hypot(gx, gz)) / RAD, edge = Math.min(x - bx0, bx1 - x, z - bz0, bz1 - z);
      colH[k * nx + i] = hAt(x, z); colC[k * nx + i] = 1 / Math.hypot(gx, 1, gz); colW[k * nx + i] = smooth(s.steep[0], s.steep[1], sl) * smooth(0, s.margin, edge) * (MK ? 1 - smooth(s.maskAbove * 0.5, s.maskAbove * 2, mAt(x, z)) : 1);
    }
    const d = mem.alloc(Float32Array, NC, "the box's distances"), band = 4 * dx + s.sink + 3;
    let maxOut = 0, maxIn = 0;
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
      const c2 = k * nx + i, h = colH[c2], co = colC[c2], w = colW[c2], x = bx0 + i * dx, z = bz0 + k * dx;
      for (let j = 0; j < ny; j++) {
        const y = by0 + j * dx, d0 = (y - h) * co, yEdge = Math.min(y - by0, by1 - y), wy = w * smooth(0, s.margin * 0.5, yEdge);
        let v = d0;
        if (Math.abs(d0) < band && wy > 0.001) { const [o] = disp(x, y, z), oc = Math.max(-s.sink, o) * wy; v = d0 - oc; if (oc > maxOut) maxOut = oc; if (-oc > maxIn) maxIn = -oc; }
        d[(k * ny + j) * nx + i] = v;
      }
    }
    // ---- surface nets
    // (its points and triangles held to the node's limits as each is made, the points to GEO_LIMITS.builder too: they are
    // built in plain arrays, and a rough or deeply cut face can put a point in nearly every cell of the box)
    const maxP = Math.min(ctx.limits?.points ?? GEO_LIMITS.points, GEO_LIMITS.builder), maxT = ctx.limits?.prims ?? GEO_LIMITS.prims;
    const at = (i, j, k) => d[(k * ny + j) * nx + i];
    const vmap = new Map(), P = [];
    const corners = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
    const edges = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
    const vert = (i, j, k) => {
      const key = (k * ny + j) * nx + i; let v = vmap.get(key); if (v !== undefined) return v;
      const val = corners.map(([a, b, c]) => at(i + a, j + b, k + c));
      let sx = 0, sy = 0, sz = 0, m = 0;
      for (const [a, b] of edges) { const va = val[a], vb = val[b]; if ((va < 0) === (vb < 0)) continue; const t = va / (va - vb), A = corners[a], B = corners[b]; sx += A[0] + (B[0] - A[0]) * t; sy += A[1] + (B[1] - A[1]) * t; sz += A[2] + (B[2] - A[2]) * t; m++; }
      v = P.length / 3;
      if (v >= maxP) overLimit(`rockface would make more than the ${maxP} points a node may have (GEO_LIMITS.points, and GEO_LIMITS.builder: they are built in plain arrays), its surface crossing that many of the box's ${NC} cells`, 'A larger dx, less rough or a shallower sink, or a smaller box.');
      P.push(bx0 + (i + sx / m) * dx, by0 + (j + sy / m) * dx, bz0 + (k + sz / m) * dx); vmap.set(key, v); return v;
    };
    const tris = [];
    const quad = (a, b, c, e, flip) => {
      if (tris.length + 2 > maxT) overLimit(`rockface would make more than the ${maxT} triangles a node may have (GEO_LIMITS.prims)`, 'A larger dx, less rough or a shallower sink, or a smaller box.');
      if (flip) tris.push([a, c, b], [a, e, c]); else tris.push([a, b, c], [a, c, e]);
    };
    for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
      const v0 = at(i, j, k), in0 = v0 < 0;
      // the x edge to (i+1): the four cells round it are (i, j-1..j, k-1..k)
      if (i < nx - 2 && (at(i + 1, j, k) < 0) !== in0) quad(vert(i, j - 1, k - 1), vert(i, j, k - 1), vert(i, j, k), vert(i, j - 1, k), !in0);
      if (j < ny - 2 && (at(i, j + 1, k) < 0) !== in0) quad(vert(i - 1, j, k - 1), vert(i - 1, j, k), vert(i, j, k), vert(i, j, k - 1), !in0);
      if (k < nz - 2 && (at(i, j, k + 1) < 0) !== in0) quad(vert(i - 1, j - 1, k), vert(i, j - 1, k), vert(i, j, k), vert(i - 1, j, k), !in0);
    }
    // Taubin smoothing (no shrinking): surface nets put each vertex at the mean of its cell's crossings, which leaves small
    // steps along the grid on gently curving rock; `smooth` passes of lambda 0.5 and mu -0.53 take them out. The mesh's rim
    // (where it meets the ground at the box's sides) stays put.
    if (s.smooth > 0 && tris.length) {
      const nv = P.length / 3, edges = new Map();
      mem.reserve(30 * tris.length, "the smoothing's edges (a map, about forty bytes an edge)");
      for (const [a, b, c] of tris) for (const [u, v] of [[a, b], [b, c], [c, a]]) { const k = u < v ? u * nv + v : v * nv + u; edges.set(k, (edges.get(k) ?? 0) + 1); }
      const deg = mem.alloc(Uint32Array, nv + 1, "the points' neighbour counts"), rim = mem.alloc(Uint8Array, nv, 'the rim');
      for (const [k, c] of edges) { const u = Math.floor(k / nv), v = k - u * nv; deg[u + 1]++; deg[v + 1]++; if (c === 1) { rim[u] = 1; rim[v] = 1; } }
      for (let i = 0; i < nv; i++) deg[i + 1] += deg[i];
      const nb = mem.alloc(Uint32Array, deg[nv], "the points' neighbours"), fill = deg.slice(0, nv);
      mem.reserve(nv, "the neighbour lists' ends (a copy of their starts)");
      for (const k of edges.keys()) { const u = Math.floor(k / nv), v = k - u * nv; nb[fill[u]++] = v; nb[fill[v]++] = u; }
      const Q = mem.alloc(Float64Array, P.length, 'the smoothed points'), R2 = mem.alloc(Float64Array, P.length, 'the smoothed points'); Q.set(P);
      const pass = f => {
        for (let i = 0; i < nv; i++) {
          const a = deg[i], b = deg[i + 1];
          if (rim[i] || b === a) { R2[i * 3] = Q[i * 3]; R2[i * 3 + 1] = Q[i * 3 + 1]; R2[i * 3 + 2] = Q[i * 3 + 2]; continue; }
          let sx = 0, sy = 0, sz = 0; for (let e = a; e < b; e++) { const j = nb[e]; sx += Q[j * 3]; sy += Q[j * 3 + 1]; sz += Q[j * 3 + 2]; }
          const m = b - a; R2[i * 3] = Q[i * 3] + f * (sx / m - Q[i * 3]); R2[i * 3 + 1] = Q[i * 3 + 1] + f * (sy / m - Q[i * 3 + 1]); R2[i * 3 + 2] = Q[i * 3 + 2] + f * (sz / m - Q[i * 3 + 2]);
        }
        Q.set(R2);
      };
      for (let k = 0; k < s.smooth; k++) { pass(0.5); pass(-0.53); }
      for (let i = 0; i < Q.length; i++) P[i] = Q[i];
    }
    // (the points' eleven numbers each, the triangles' corners and the field's faceSink layer, before they are made)
    const np = P.length / 3;
    plannedFits(ctx.limits, { points: np, prims: tris.length, vertices: 3 * tris.length, values: 11 * np + fnx * fnz }, `rockface (${np} points, ${tris.length} triangles)`);
    const N = new Float32Array(np * 3), A1 = what => mem.alloc(Float32Array, np, `the points' ${what}`), ledge = A1('ledges'), over = A1('overhangs'), crack = A1('cracks'), bedA = A1('beds'), steep = A1('steepness');
    const tri3 = (x, y, z) => { const fx = Math.max(0, Math.min(nx - 1.0001, (x - bx0) / dx)), fy = Math.max(0, Math.min(ny - 1.0001, (y - by0) / dx)), fz = Math.max(0, Math.min(nz - 1.0001, (z - bz0) / dx)), i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz), u = fx - i, v = fy - j, w = fz - k;
      const l = (jj, kk) => at(i, jj, kk) * (1 - u) + at(i + 1, jj, kk) * u; return (l(j, k) * (1 - v) + l(j + 1, k) * v) * (1 - w) + (l(j, k + 1) * (1 - v) + l(j + 1, k + 1) * v) * w; };
    for (let q = 0; q < np; q++) {
      const x = P[q * 3], y = P[q * 3 + 1], z = P[q * 3 + 2], e = dx * 0.75;
      const n = unit([tri3(x + e, y, z) - tri3(x - e, y, z), tri3(x, y + e, z) - tri3(x, y - e, z), tri3(x, y, z + e) - tri3(x, y, z - e)]);
      N.set(n, q * 3);
      const [, lg, ck, bd] = disp(x, y, z), i = Math.max(0, Math.min(nx - 1, Math.round((x - bx0) / dx))), k = Math.max(0, Math.min(nz - 1, Math.round((z - bz0) / dx)));
      const st = colW[k * nx + i];
      ledge[q] = smooth(0.55, 0.85, n[1]) * smooth(0.3, 0.8, lg) * st; over[q] = smooth(-0.05, -0.45, n[1]); crack[q] = ck * st; bedA[q] = bd; steep[q] = st;
    }
    g.points.count = np; g.points.set('P', 'f32', 3, Float32Array.from(P)); g.points.set('N', 'f32', 3, N);
    for (const [k, a] of [['ledge', ledge], ['overhang', over], ['crack', crack], ['bed', bedA], ['steep', steep]]) g.points.set(k, 'f32', 1, a);
    g.setPolys(tris, true);
    // areas
    let area = 0, oa = 0, la = 0;
    for (const [a, b, c] of tris) {
      const u = [P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2]], v = [P[c * 3] - P[a * 3], P[c * 3 + 1] - P[a * 3 + 1], P[c * 3 + 2] - P[a * 3 + 2]];
      const cr = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], ar = Math.hypot(...cr) / 2; area += ar;
      if (cr[1] < -0.05 * 2 * ar) oa += ar; if ((ledge[a] + ledge[b] + ledge[c]) / 3 > 0.5) la += ar;
    }
    // the ground under the face: sunk by `sink` where the face takes its displacement (and a little round it)
    const sinkL = new Float32Array(fnx * fnz);
    for (let k = 0; k < fnz; k++) for (let i = 0; i < fnx; i++) {
      const x = fox + (i + 0.5) * fdx, z = foz + (k + 0.5) * fdx;
      if (x < bx0 || x > bx1 || z < bz0 || z > bz1) continue;
      const ci = Math.min(nx - 1, Math.round((x - bx0) / dx)), ck = Math.min(nz - 1, Math.round((z - bz0) / dx)), h = H[k * fnx + i];
      if (h < by0 || h > by1) continue;
      sinkL[k * fnx + i] = (s.sink + 0.5) * Math.min(1, colW[ck * nx + ci] * 3);
    }
    f.setLayer('faceSink', sinkL); g.fields = out.fields;
    g.detail.rockface = { cells: NC, triangles: tris.length, area, overhangArea: oa, ledgeArea: la, maxOut, maxIn };
    return g;
  },
};

export default [rockface];
