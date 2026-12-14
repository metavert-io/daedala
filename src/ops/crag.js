// crag: craggy, jointed rock and the ice that collects on it, near a path (a climbing route up a face), meshed from a
// signed-distance field (daedala/solvers/crag: blocks cut by the beds and two joint sets, each with a planar outer face set
// out or back, cracks between them floored a metre down, a few blocks fallen out; water ice in the flows traced down the
// face's fall line, gathering in its gullies and corners; the wet rock round them and in streaks below the beds) over a
// coarse base (a volume's distance field: the face as it stands), in levels of detail: each level's own cell size out to its
// own reach from the path. The base takes over again away from the path, on gentle ground and under a mask.
// Surface nets per chunk of cells (only chunks the base surface crosses near the path): one vertex per crossed cell, at the
// mean of its edge crossings, normals from the sampled field's gradient. Points carry N, ice (m of ice over the rock), wet
// (0..1), crack (1 in a joint or a niche), recess and proud (m the point lies below or above the base), block (0..1, which
// block), edge (0..1, a convex edge), gone (1 where a block has fallen out); prims carry lod (which level), s (m along the
// path to the nearest point) and side (m from the path). detail.crag: the settings, the path and the flows (to evaluate the
// same field elsewhere: cragField), the drips (icicle sites under roofs and ice lips: [x, y, z, rate]) and counts.
import { Geometry } from '../geo/geometry.js';
import { cragField, volumeSampler, gridSampler2, CRAG_DEFAULTS, flowSettings, flowWork } from '../solvers/crag.js';
import { GEO_LIMITS, loopGuard, nodeMemory, overLimit, plannedFits, plannedWork, workCounter } from '../geo/limits.js';
import { fail } from '../errors.js';
import * as SH from './shapes.js';

// levels of detail: a few, each a cell of at least 1 cm reaching out at most 10 km (the chunks they ask for are counted too)
function checkLods(v, key, op, node) {
  const bad = m => fail('setting_value', `${op.name} setting '${key}' (node '${node}'): ${m}.`, { node, op: op.name, hint: "[{ dx: 0.25, reach: 14 }, { dx: 0.6, reach: 55 }]" });
  if (v.length < 1 || v.length > 8) bad('give 1 to 8 levels');
  return v.map((l, k) => {
    if (!l || typeof l !== 'object' || Array.isArray(l) || Object.keys(l).some(x => x !== 'dx' && x !== 'reach')) bad(`level ${k} must be { dx, reach }`);
    if (!(typeof l.dx === 'number' && l.dx >= 0.01 && l.dx <= 100)) bad(`level ${k}: dx must be from 0.01 to 100 (m), got ${JSON.stringify(l.dx)}`);
    if (!(typeof l.reach === 'number' && l.reach >= 0 && l.reach <= 10000)) bad(`level ${k}: reach must be from 0 to 10000 (m), got ${JSON.stringify(l.reach)}`);
    return { dx: l.dx, reach: l.reach };
  });
}

const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
// the most chunks a level may find near the path, each held in a map until it is meshed (some 150 bytes a chunk): many
// times what any route's levels need (a reach of kilometres at a fine cell asks for billions)
const CRAG_MAX_CHUNKS = 1 << 20;
// What the mesh's plain arrays hold, in values (two a number): a point made (its place, normal, seven attributes and whether a
// kept triangle uses it) and a triangle kept (its corners, level, s and side); counted in steps of this many
const POINT_WORDS = 28, TRIANGLE_WORDS = 12, MESH_STEP = 1 << 10;

const crag = {
  name: 'crag', version: 1, category: 'make',
  summary: 'Craggy, jointed rock and the ice that collects on it near a path (a route up a face): blocks cut by the beds and two joint sets with planar faces set out or back, cracks, roofs over fallen-out blocks, water ice in flows traced down the face into its gullies and corners, the wet rock round them; meshed by surface nets in levels of detail (each level\'s cell size to its reach from the path), over a coarse base distance field that takes over away from the path. Points carry N, ice, wet, crack, recess, proud, block, edge, gone; prims lod, s, side; detail.crag the field\'s settings, path, flows and the drips (icicle sites).',
  inputs: { min: 2, max: 3, doc: "1: a volume field with the base's signed distance (negative in rock: an sdf op's output); 2: the path (its first polyline: the route up the face); 3 (optional): a height field whose `mask` layer turns the crag off where it is under maskAbove (e.g. a rock face's faceSink: only where there is a face)." },
  settings: {
    field: { type: 'string', default: '', doc: 'The volume field (default: the first with the layer).' },
    layer: { type: 'string', default: 'sdf', doc: 'The volume\'s distance layer.' },
    band: { type: 'vec2', default: [40, 55], doc: 'Full crag within band[0] m of the path, fading to none at band[1].' },
    steep: { type: 'vec2', default: [0.84, 0.66], doc: 'By the base\'s normal y: no crag above steep[0] (gentle ground), all of it below steep[1].' },
    beds: { type: 'object', check: SH.shaped(SH.obj({ dip: SH.num(-360, 360), dipDir: SH.num(-720, 720), spacing: SH.num(0.05, 1e4), jitter: SH.num(0, 0.5), gap: SH.vec(2, 0, 100) })), default: CRAG_DEFAULTS.beds, doc: 'The beds: { dip, dipDir (deg), spacing (m), jitter (0..0.5 of spacing), gap: [min, max] crack width (m) }.' },
    joints: { type: 'array', check: SH.shaped(SH.listOf(SH.obj({ strike: SH.num(-720, 720), dip: SH.num(-360, 360), spacing: SH.num(0.05, 1e4), jitter: SH.num(0, 1), gap: SH.vec(2, 0, 100), stagger: SH.num(0, 1) }), 8)), default: CRAG_DEFAULTS.joints, doc: 'Two joint sets: [{ strike, dip (deg), spacing (m), jitter, gap: [min, max] (m), stagger (0..1: shifted from bed to bed) }].' },
    relief: { type: 'number', default: CRAG_DEFAULTS.relief, min: 0, doc: 'Blocks stand out or back by up to this (m).' },
    swell: { type: 'number', default: CRAG_DEFAULTS.swell, min: 0, doc: 'A larger swell shared by neighbouring blocks (m).' },
    swellScale: { type: 'number', default: CRAG_DEFAULTS.swellScale, min: 0.5, doc: 'Its scale (m).' },
    missing: { type: 'number', default: CRAG_DEFAULTS.missing, min: 0, max: 1, doc: 'Share of blocks fallen out (niches, roofs over them).' },
    missingDepth: { type: 'vec2', default: CRAG_DEFAULTS.missingDepth, doc: 'How far back a fallen block\'s place is (m).' },
    tilt: { type: 'number', default: CRAG_DEFAULTS.tilt, min: 0, doc: 'How far a block\'s face turns from the base (slope of the turn).' },
    chamfer: { type: 'number', default: CRAG_DEFAULTS.chamfer, min: 0, max: 1, doc: 'Share of blocks with a corner cut off.' },
    crackDepth: { type: 'vec2', default: CRAG_DEFAULTS.crackDepth, doc: 'The cracks are floored this far below the base (m).' },
    ice: { type: 'object', check: SH.shaped(SH.obj({ max: SH.num(0, 100), bulge: SH.num(0, 100), through: SH.num(0, 10) })), default: CRAG_DEFAULTS.ice, doc: '{ max (m, the thickest ice), bulge (m, bulges in it) }.' },
    flows: { type: 'object', check: SH.shaped(SH.obj({ count: SH.int(0, 1000), maxLength: SH.num(0, 2000), minLength: SH.num(0, 2000), width: SH.vec(2, 0, 100), thick: SH.vec(2, 0, 100), icy: SH.num(0, 1), stretch: SH.num(0.01, 1e4), step: SH.num(0.1, 100), seed: SH.num() })), default: {}, doc: 'The water ice\'s flows: { count (sources, 40), maxLength (m, 140), minLength (12), width: [top, bottom] (m), thick: [top, bottom] (m), icy (share frozen, 0.62), stretch (m, frozen and bare stretches along a flow), step (m) }.' },
    lods: { type: 'array', default: [{ dx: 0.25, reach: 14 }, { dx: 0.6, reach: 55 }], check: checkLods, doc: 'Levels of detail: [{ dx (cell, m), reach (m from the path) }], finest first.' },
    chunk: { type: 'int', default: 40, min: 8, max: 128, doc: 'Cells a side per chunk.' },
    mask: { type: 'string', default: 'faceSink', doc: 'The third input\'s mask layer.' },
    maskAbove: { type: 'number', default: 0.05, doc: 'No crag (and no mesh) where the mask is under this.' },
    maskFull: { type: 'number', default: 1.5, doc: 'The crag is full where the mask is above this.' },
    drips: { type: 'number', default: 0.3, min: 0.02, doc: 'Icicle sites at most this close (m) on the finest level.' },
    seed: { type: 'int', default: 1 },
  },
  reads: ['field: volume (layer)', 'curves: P', 'field: mask?'],
  writes: ['polygons (triangles, outward); point N, ice, wet, crack, recess, proud, block, edge, gone; prim lod, s, side', 'detail.crag: { settings, path, flows, drips, lods: [{ dx, reach, chunks, triangles }] }'],
  example: "g.crag('crag', [headwallSdf, routeLine, headwallFace], { band: [40, 55], lods: [{ dx: 0.25, reach: 14 }, { dx: 0.6, reach: 55 }] })",
  pitfalls: ['Each level meshes every chunk its reach touches: cells grow with (reach x path length) / dx^2.', 'The mesh follows the field, not the base: put things on it with cragField(detail.crag) over the same base (what the op read), not with the base alone.', 'Levels overlap: draw one per place (by distance), or the coarser shows through the finer.'],
  cook: async (ctx, [vol, line, maskSrc], s) => {
    const fields = [...vol.fields.values()].filter(f => f.kind === 'volume' && f.layers.has(s.layer));
    const vf = s.field ? vol.fields.get(s.field) : fields[0];
    if (!vf) ctx.fail('missing_field', `crag needs a volume field with the layer '${s.layer}' as its first input.`);
    const [n0, n1, n2] = vf.dims, box0 = [vf.origin[0] + vf.dx / 2, vf.origin[1] + vf.dx / 2, vf.origin[2] + vf.dx / 2];
    const base = volumeSampler({ data: vf.layer(s.layer), dims: [n0, n1, n2], box0, dx: vf.dx });
    if (!line?.primCount) ctx.fail('missing_input', 'crag needs the path as a polyline (second input).');
    const path = []; for (let v = line.primStart[0]; v < line.primStart[1]; v++) { const q = line.vertPoint[v]; path.push([line.P[q * 3], line.P[q * 3 + 1], line.P[q * 3 + 2]]); }
    let mask = null, maskSpec = null;
    if (maskSrc) {
      const hf = [...maskSrc.fields.values()].find(f => f.kind === 'height' && f.layers.has(s.mask));
      if (!hf) ctx.fail('missing_layer', `crag's third input has no height field with the layer '${s.mask}'.`);
      const raw = gridSampler2({ data: hf.layer(s.mask), nx: hf.dims[0], nz: hf.dims[1], origin: [hf.origin[0], hf.origin[2]], dx: hf.dx });
      mask = (x, z) => smooth(s.maskAbove, s.maskFull, raw(x, z));
      maskSpec = { origin: [hf.origin[0], hf.origin[2]], dx: hf.dx, nx: hf.dims[0], nz: hf.dims[1], above: s.maskAbove, full: s.maskFull, layer: s.mask };
      maskSpec.raw = raw;
    }
    const settings = { band: s.band, steep: s.steep, beds: s.beds, joints: s.joints, relief: s.relief, swell: s.swell, swellScale: s.swellScale, missing: s.missing, missingDepth: s.missingDepth, tilt: s.tilt, chamfer: s.chamfer, crackDepth: s.crackDepth, ice: s.ice, seed: s.seed };
    // (the flows' tracing, held to its budget before it starts: each source's flow at most maxLength / step steps)
    const fl = flowSettings(s.flows);
    plannedWork(ctx.limits, 'crag', flowWork(s.flows), { where: 'crag', product: `flow steps (${fl.count} flows x ${Math.ceil(fl.maxLength / fl.step)} steps: maxLength ${fl.maxLength} m in steps of ${fl.step} m)`, ask: 'Fewer flows (flows.count), a shorter flows.maxLength or a longer flows.step' });
    // (the field's samples, counted as they are about to be taken: every chunk's (chunk + 3)^3 and every point made, an eighth
    // for each chunk looked for near the path, and the path's search and the bucket grids as cragField counts them (a page
    // passes neither); with what its grids and caches hold, as they grow)
    const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'crag');
    const work = workCounter(ctx.limits, 'cragField', { where: 'crag', product: "samples of its field (each meshed chunk's (chunk + 3)^3 and each point made, an eighth for each chunk looked for, a 32nd for each cell the path's search looks through, a quarter for each cell of its bucket grids)", ask: 'Coarser levels (a larger dx), a shorter reach, fewer or narrower flows, or a shorter path' });
    const F = cragField({ ...settings, base, path, mask, flowSettings: s.flows, work, mem });
    // ---- each level: chunks near the path the base surface crosses, sampled, meshed by surface nets
    const P = [], N = [], A = { ice: [], wet: [], crack: [], recess: [], proud: [], block: [], gone: [] }, T = [], primLod = [], primS = [], primSide = [], lodStats = [];
    const C = s.chunk;
    const corners = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
    const edges = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
    const margin = s.relief + s.swell + Math.max(s.missingDepth[1], s.crackDepth[1]) + (s.ice?.max ?? 0.4) * 1.7 + 0.3;
    // (the mesh, counted as it is made: the triangles kept and the points they use are what the output holds (14 numbers a
    // point, 3 a triangle), held to the node's limits as each triangle is kept; every point made, used or not, is held in
    // plain arrays until the end, to the builder's limit)
    const lim = ctx.limits ?? GEO_LIMITS, seen = [];
    let kept = 0, np1 = 0, pointsHeld = 0, trisHeld = 0;
    const use = v => { if (!seen[v]) { seen[v] = 1; np1++; } };
    for (let L = 0; L < s.lods.length; L++) {
      const { dx, reach } = s.lods[L], size = C * dx, keys = new Map(), guard = loopGuard(`crag: chunks of level ${L} along the path`);
      // (chunks within reach of the path, and the base surface near them)
      for (let i = 0; i + 1 < path.length; i++) {
        const a = path[i], b = path[i + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), steps = Math.max(1, Math.ceil(len / (size * 0.5)));
        for (let t = 0; t <= steps; t++) {
          const p = [a[0] + (b[0] - a[0]) * t / steps, a[1] + (b[1] - a[1]) * t / steps, a[2] + (b[2] - a[2]) * t / steps], r = reach + size;
          { const span = c => { const d = Math.floor((p[c] + r) / size) - Math.floor((p[c] - r) / size) + 1; return d > 0 ? d : 0; }; work.add(span(0) * span(1) * span(2) / 8); }
          for (let cz = Math.floor((p[2] - r) / size); cz <= Math.floor((p[2] + r) / size); cz++) for (let cy = Math.floor((p[1] - r) / size); cy <= Math.floor((p[1] + r) / size); cy++) for (let cx = Math.floor((p[0] - r) / size); cx <= Math.floor((p[0] + r) / size); cx++) {
            guard();
            const k = `${cx},${cy},${cz}`; if (keys.has(k)) continue;
            const mx = (cx + 0.5) * size, my = (cy + 0.5) * size, mz = (cz + 0.5) * size;
            if (Math.hypot(mx - p[0], my - p[1], mz - p[2]) > reach + size * 0.9) continue;
            if (keys.size >= CRAG_MAX_CHUNKS) overLimit(`crag: level ${L} (cells of ${dx} m out to ${reach} m) finds more than ${CRAG_MAX_CHUNKS} chunks of ${C} cells a side near the path`, 'A coarser dx, a smaller reach, or a larger chunk.');
            keys.set(k, [cx, cy, cz]);
          }
        }
      }
      let chunks = 0, tris0 = T.length;
      const M = C + 3, val = mem.alloc(Float32Array, M * M * M, "a chunk's samples"), vid = mem.alloc(Int32Array, M * M * M, "a chunk's samples' points");
      for (const [cx, cy, cz] of keys.values()) {
        // (the base surface must cross the chunk)
        const ox = cx * size - dx, oy = cy * size - dx, oz = cz * size - dx;
        if (Math.abs(base(ox + size / 2 + dx, oy + size / 2 + dx, oz + size / 2 + dx)) > size * 0.9 + margin) continue;
        if (F.pathAt(ox + size / 2 + dx, oy + size / 2 + dx, oz + size / 2 + dx, reach + size).d > reach + size * 0.9) continue;
        let any = false, sign = 0;
        work.add(M * M * M);
        for (let k = 0; k < M; k++) for (let j = 0; j < M; j++) for (let i = 0; i < M; i++) {
          const x = ox + i * dx, y = oy + j * dx, z = oz + k * dx, b = base(x, y, z);
          const v = Math.abs(b) > margin ? b : F.at(x, y, z);
          val[(k * M + j) * M + i] = v;
          const sg = v < 0 ? -1 : 1; if (!sign) sign = sg; else if (sg !== sign) any = true;
        }
        if (!any) continue;
        chunks++;
        vid.fill(-1);
        const at = (i, j, k) => val[(k * M + j) * M + i];
        // a cell's vertex (cells 0..M-2), made once
        const vert = (i, j, k) => {
          const key = (k * M + j) * M + i; if (vid[key] >= 0) return vid[key];
          const c8 = corners.map(([a, b, c]) => at(i + a, j + b, k + c));
          let sx = 0, sy = 0, sz = 0, m = 0;
          for (const [a, b] of edges) { const va = c8[a], vb = c8[b]; if ((va < 0) === (vb < 0)) continue; const t = va / (va - vb), Ca = corners[a], Cb = corners[b]; sx += Ca[0] + (Cb[0] - Ca[0]) * t; sy += Ca[1] + (Cb[1] - Ca[1]) * t; sz += Ca[2] + (Cb[2] - Ca[2]) * t; m++; }
          const fx = sx / m, fy = sy / m, fz = sz / m, x = ox + (i + fx) * dx, y = oy + (j + fy) * dx, z = oz + (k + fz) * dx;
          // (the normal: the trilinear field's gradient at the vertex)
          const gx = ((c8[1] - c8[0]) * (1 - fy) + (c8[3] - c8[2]) * fy) * (1 - fz) + ((c8[5] - c8[4]) * (1 - fy) + (c8[7] - c8[6]) * fy) * fz;
          const gy = ((c8[2] - c8[0]) * (1 - fx) + (c8[3] - c8[1]) * fx) * (1 - fz) + ((c8[6] - c8[4]) * (1 - fx) + (c8[7] - c8[5]) * fx) * fz;
          const gz = ((c8[4] - c8[0]) * (1 - fx) + (c8[5] - c8[1]) * fx) * (1 - fy) + ((c8[6] - c8[2]) * (1 - fx) + (c8[7] - c8[3]) * fx) * fy;
          const gl = Math.hypot(gx, gy, gz) || 1;
          if (P.length >= 3 * GEO_LIMITS.builder) overLimit(`crag: more than GEO_LIMITS.builder (${GEO_LIMITS.builder}) points made by level ${L}`, 'A coarser dx, a smaller reach or band, or a mask.');
          const v = P.length / 3;
          if (v >= pointsHeld) { mem.reserve(MESH_STEP * POINT_WORDS, 'the points made (plain arrays)'); pointsHeld += MESH_STEP; }
          P.push(x, y, z); N.push(gx / gl, gy / gl, gz / gl); seen.push(0);
          work.add(1);
          const q = F.sample(x, y, z);
          A.ice.push(q.ice); A.wet.push(q.wet); A.crack.push(q.crack); A.recess.push(q.recess); A.proud.push(q.proud); A.block.push(q.block); A.gone.push(q.gone);
          vid[key] = v; return v;
        };
        const tri = (a, b, c) => {
          const x = (P[a * 3] + P[b * 3] + P[c * 3]) / 3, y = (P[a * 3 + 1] + P[b * 3 + 1] + P[c * 3 + 1]) / 3, z = (P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3;
          const near = F.pathAt(x, y, z, reach + 1);
          if (!(near.d < reach)) return;
          if (mask && !(maskSpec.raw(x, z) > s.maskAbove)) return;
          use(a); use(b); use(c); kept++;
          if (np1 > lim.points || kept > lim.prims || 3 * kept > lim.vertices || 14 * np1 + 3 * kept > lim.values) plannedFits(lim, { points: np1, prims: kept, vertices: 3 * kept, values: 14 * np1 + 3 * kept }, `crag (${kept} triangles by level ${L})`);
          if (kept > trisHeld) { mem.reserve(MESH_STEP * TRIANGLE_WORDS, 'the triangles kept (plain arrays)'); trisHeld += MESH_STEP; }
          T.push(a, b, c); primLod.push(L); primS.push(near.s); primSide.push(near.d);
        };
        const quad = (a, b, c, e, flip) => { if (flip) { tri(a, c, b); tri(a, e, c); } else { tri(a, b, c); tri(a, c, e); } };
        // (edges owned by this chunk: samples 1..C along each axis; their four cells are 0..C)
        for (let k = 1; k <= C; k++) for (let j = 1; j <= C; j++) for (let i = 1; i <= C; i++) {
          const v0 = at(i, j, k), in0 = v0 < 0;
          if ((at(i + 1, j, k) < 0) !== in0) quad(vert(i, j - 1, k - 1), vert(i, j, k - 1), vert(i, j, k), vert(i, j - 1, k), !in0);
          if ((at(i, j + 1, k) < 0) !== in0) quad(vert(i - 1, j, k - 1), vert(i - 1, j, k), vert(i, j, k), vert(i, j, k - 1), !in0);
          if ((at(i, j, k + 1) < 0) !== in0) quad(vert(i - 1, j - 1, k), vert(i, j - 1, k), vert(i, j, k), vert(i - 1, j, k), !in0);
        }
      }
      lodStats.push({ dx, reach, chunks, triangles: (T.length - tris0) / 3 });
      ctx.log?.(`crag lod ${L}: ${chunks} chunks, ${(T.length - tris0) / 3} triangles`);
    }
    // ---- drop vertices no kept triangle uses; convexity per vertex (its neighbours' mean against its normal)
    const np0 = P.length / 3, used = mem.alloc(Int32Array, np0, "the points' new numbers").fill(-1);
    let np = 0; for (const v of T) if (used[v] < 0) used[v] = np++;
    const Pn = new Float32Array(np * 3), Nn = new Float32Array(np * 3);
    for (let v = 0; v < np0; v++) { const u = used[v]; if (u < 0) continue; Pn[u * 3] = P[v * 3]; Pn[u * 3 + 1] = P[v * 3 + 1]; Pn[u * 3 + 2] = P[v * 3 + 2]; Nn[u * 3] = N[v * 3]; Nn[u * 3 + 1] = N[v * 3 + 1]; Nn[u * 3 + 2] = N[v * 3 + 2]; }
    const Tn = Uint32Array.from(T, v => used[v]);
    const sum = mem.alloc(Float64Array, np * 3, "the points' neighbours' sums"), cnt = mem.alloc(Float32Array, np, "the points' neighbour counts"), elen = mem.alloc(Float64Array, np, "the points' edge lengths");
    for (let t = 0; t < Tn.length; t += 3) for (let e = 0; e < 3; e++) {
      const a = Tn[t + e], b = Tn[t + (e + 1) % 3], l = Math.hypot(Pn[a * 3] - Pn[b * 3], Pn[a * 3 + 1] - Pn[b * 3 + 1], Pn[a * 3 + 2] - Pn[b * 3 + 2]);
      for (const [p, q] of [[a, b], [b, a]]) { sum[p * 3] += Pn[q * 3]; sum[p * 3 + 1] += Pn[q * 3 + 1]; sum[p * 3 + 2] += Pn[q * 3 + 2]; cnt[p]++; elen[p] += l; }
    }
    const edge = new Float32Array(np);
    for (let v = 0; v < np; v++) {
      if (!cnt[v]) continue;
      const mx = sum[v * 3] / cnt[v] - Pn[v * 3], my = sum[v * 3 + 1] / cnt[v] - Pn[v * 3 + 1], mz = sum[v * 3 + 2] / cnt[v] - Pn[v * 3 + 2], el = elen[v] / cnt[v] || 1;
      edge[v] = smooth(0.06, 0.32, -(mx * Nn[v * 3] + my * Nn[v * 3 + 1] + mz * Nn[v * 3 + 2]) / el);
    }
    const pick = a => { const o = mem.alloc(Float32Array, np, "the points' kept values"); for (let v = 0; v < np0; v++) if (used[v] >= 0) o[used[v]] = a[v]; return o; };
    // ---- the drips: icicle sites under roofs (facing down) where the rock is wet, and on ice lips, on the finest level
    const drips = [], taken = new Set(), dg = s.drips;
    const lod0 = mem.alloc(Uint8Array, np, 'the finest level\'s points'); for (let t = 0; t < Tn.length / 3; t++) if (primLod[t] === 0) { lod0[Tn[t * 3]] = 1; lod0[Tn[t * 3 + 1]] = 1; lod0[Tn[t * 3 + 2]] = 1; }
    const ICE = pick(A.ice), WET = pick(A.wet);
    for (let v = 0; v < np; v++) {
      if (!lod0[v]) continue;
      const ny = Nn[v * 3 + 1], wet = WET[v], ice = ICE[v];
      if (!((ny < -0.45 && wet > 0.3) || (ny < -0.15 && ice > 0.04))) continue;
      const k = `${Math.floor(Pn[v * 3] / dg)},${Math.floor(Pn[v * 3 + 1] / dg)},${Math.floor(Pn[v * 3 + 2] / dg)}`; if (taken.has(k)) continue; taken.add(k);
      drips.push([+Pn[v * 3].toFixed(3), +Pn[v * 3 + 1].toFixed(3), +Pn[v * 3 + 2].toFixed(3), +Math.min(1, wet + ice * 4).toFixed(3)]);
    }
    const g = new Geometry();
    g.points.count = np; g.points.set('P', 'f32', 3, Pn); g.points.set('N', 'f32', 3, Nn);
    for (const k of Object.keys(A)) g.points.set(k, 'f32', 1, pick(A[k]));
    g.points.set('edge', 'f32', 1, edge);
    const nt = Tn.length / 3, start = new Uint32Array(nt + 1); for (let t = 0; t <= nt; t++) start[t] = t * 3;
    g.setTopology(start, Tn, new Uint8Array(nt).fill(1));
    g.prims.set('lod', 'f32', 1, Float32Array.from(primLod)); g.prims.set('s', 'f32', 1, Float32Array.from(primS)); g.prims.set('side', 'f32', 1, Float32Array.from(primSide));
    if (maskSpec) delete maskSpec.raw;
    g.detail.crag = { settings, path: path.map(p => p.map(v => +v.toFixed(3))), flows: F.flows, drips, mask: maskSpec, base: { box0, dims: [n0, n1, n2], dx: vf.dx }, lods: lodStats, length: F.pathIndex.length };
    return g;
  },
};

export default [crag];
