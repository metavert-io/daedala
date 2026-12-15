// leaf and twig: leaves, flowers, needles and fern fronds modelled as real geometry (src/geo/plants.js), one organ at a time
// (leaf) or a whole spray as it fills a cell of a texture atlas (twig), ready for bake. Points carry shade, leafid, wood,
// thick and woodx (what a line of sight crossing them adds to the thickness of leaf tissue, and of wood), vein, N.
import { Geometry } from '../geo/geometry.js';
import { fail } from '../errors.js';
import { pointNormals } from './modify.js';
import { toView, rasterize } from '../geo/raster.js';
import * as PL from '../geo/plants.js';
import { nodeMemory } from '../geo/limits.js';

const CM = 0.01;
// the largest cell the twig op draws (m a side): the biggest preset's is 0.60
const TWIG_MAX_SIZE = 2;
// the largest leaf the leaf op makes (m): a leaf's own size, far past any plant's (the largest preset's is 0.56)
const LEAF_MAX_SIZE = 10;

/** A Shape (cm) as Geometry (metres): quads, normals, the per-point values; thick and woodx for bake's sums. */
export function shapeToGeometry(shape, { levels = 2, cell = null } = {}) {
  const n = shape.n, P = new Float32Array(n * 3);
  for (let i = 0; i < n * 3; i++) P[i] = shape.co[i] * CM;
  const g = Geometry.fromPositions(P), nq = shape.q.length / 4;
  const start = new Uint32Array(nq + 1), vp = Uint32Array.from(shape.q), closed = new Uint8Array(nq).fill(1);
  for (let k = 0; k <= nq; k++) start[k] = k * 4;
  g.setTopology(start, vp, closed);
  const A = shape.at, f = k => Float32Array.from(A[k]), thick = new Float32Array(n), woodx = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const w = A.wood[i], wf = levels === 3 ? (w > 0.75 ? 1 : 0) : w, once = A.tube[i] ? 0.5 : 1;   // a tube is crossed twice
    thick[i] = A.tau[i] * (1 - wf) * once; woodx[i] = wf * once;
  }
  for (const k of ['shade', 'leafid', 'wood', 'vein']) g.points.set(k, 'f32', 1, f(k));
  g.points.set('thick', 'f32', 1, thick); g.points.set('woodx', 'f32', 1, woodx);
  g.points.set('N', 'f32', 3, pointNormals(g));
  if (cell !== null) g.prims.set('cell', 'i32', 1, new Int32Array(nq).fill(cell));
  return g;
}

/** Share of a cell (frame [-w/2, 0, w/2, h] in cm) that the shape covers, seen from the front: texels over half covered.
 * mem: the node's account its triangles are counted on. */
function coverageOf(shape, w, h, mem, res = 200) {
  const nq = shape.q.length / 4, tris = mem.alloc(Uint32Array, nq * 6, "the shape's triangles");
  for (let k = 0; k < nq; k++) { const q = shape.q.slice(k * 4, k * 4 + 4); tris.set([q[0], q[1], q[2], q[0], q[2], q[3]], k * 6); }
  const rw = Math.round(res * Math.min(1, w / h)), rh = Math.round(res * Math.min(1, h / w));
  const r = rasterize({ pts: toView(shape.co, 'front'), tris, triPrim: mem.alloc(Uint32Array, nq * 2, "the shape's triangles' prims"), frame: [-w / 2, 0, w / 2, h], w: rw, h: rh, samples: 2 });
  let c = 0; for (const a of r.alpha) if (a > 0.5) c++;
  return c / r.alpha.length;
}

// a shape override is plain data: numbers within +-1000 (cm and degrees and counts), short words, true or false, and
// lists of them a few deep, at most 256 values in all (the twig cell's own budget, GEO_LIMITS.builder, stops the rest)
function checkShape(v, key, op, node) {
  let count = 0;
  const bad = msg => fail('setting_value', `${op.name} setting '${key}': ${msg}.`, { node, op: op.name });
  const walk = (x, path, depth) => {
    if (++count > 256) bad('more than 256 values');
    if (typeof x === 'number') { if (!Number.isFinite(x) || Math.abs(x) > 1000) bad(`${path} must be a number from -1000 to 1000, got ${x}`); return; }
    if (typeof x === 'boolean') return;
    if (typeof x === 'string') { if (x.length > 32) bad(`${path} is longer than 32 characters`); return; }
    if (Array.isArray(x) && depth < 4) { x.forEach((y, i) => walk(y, `${path}[${i}]`, depth + 1)); return; }
    bad(`${path} must be a number, a word, true or false, or a list of them`);
  };
  for (const [k, x] of Object.entries(v)) walk(x, k, 0);
  return structuredClone(v);
}

const twig = {
  name: 'twig', version: 1, category: 'grow',
  summary: 'A spray as it fills one cell of a foliage atlas, modelled leaf by leaf (veins in relief, serrate margins, petioles, buds): maple twigs, cherry in blossom and in leaf, pine tufts with their candles, bamboo twigs, clipped azalea shoots and azalea in flower, cedar plumes, fern fronds (with the plan of every pinna), bare winter twigs, single leaves, petals and pinnae. Stem at the bottom-centre of the cell, built in the xy plane facing +z: bake it with view front and mode atlas.',
  inputs: { min: 0, max: 0 },
  settings: {
    preset: { type: 'enum', values: Object.keys(PL.TWIGS), required: true, doc: 'What the cell holds. maple, cherry (variants 0-1 in blossom, 2-3 in leaf), pine (variant 2 seen from above, stem at the cell centre), bamboo, azalea, azalea_flower, cedar: sprays; maple_bare, cherry_bare: the same twigs in winter; maple_leaf, petal: one leaf or petal face-on filling the cell; fern: one frond (detail.twig.plan); fern_pinna: one pinna lying flat from the left-centre (variants 0-7, lengths 6.6 to 1.4 cm).' },
    variant: { type: 'int', max: 1000000, default: 0, min: 0, doc: 'Which of the preset\'s shapes (0-3; fern_pinna 0-7).' },
    cell: { type: 'int', max: 1000000, default: -1, min: -1, doc: "The prim attribute cell for bake's atlas mode (-1: the variant)." },
    size: { type: 'numbers', default: [], doc: 'Cell width and height in metres, at most 2 (default: the preset\'s: maple 0.30, pine 0.16, bamboo 0.24, azalea 0.09, fern 0.14 x 0.56, cedar 0.60, maple_leaf 0.07, petal 0.02, fern_pinna 0.072 x 0.036, the desert sprays 0.20; a desert spray in a cell over 0.40 keeps its 0.40 length).' },
    seed: { type: 'int', default: 0 },
    rich: { type: 'int', default: 0, min: -8, max: 8, doc: 'Richer (more leaves, nodes, needles) above 0, sparser below (-8 to 8).' },
    steer: { type: 'bool', default: true, doc: 'Steer the coverage into the preset\'s range (maple 0.47-0.58, pine 0.36-0.48, azalea 0.66-0.74) by rebuilding one step richer or sparser.' },
    coverage: { type: 'numbers', default: [], doc: 'Your own coverage range [lo, hi] (share of the cell\'s texels over half covered).' },
    shape: { type: 'object', default: {}, check: checkShape, doc: "Overrides of the variant's table entry (numbers from -1000 to 1000, lists of them, words; at most 256 values), e.g. maple { lean, bend, L (cm), nodes, leafy, vig, fork }, cherry { lean, bend, L, side, fork, gap }, pine { Ls, nf, L0, spread, ... }, fern { pairs, lean, bend, el0, droop }." },
  },
  writes: ['points: P (m), N, shade, leafid, wood (0 leaf, 0.5 petal, 1 wood), vein, thick and woodx (tissue and wood per crossing: thickness sums)', 'prims: cell', 'detail.twig: preset, variant, size, rich, coverage, levels; fern: plan { rachis [[x, y, radius]], pinnae [[foot x, y, tip x, y, length, arc, leafid, side]] } in metres'],
  example: "g.merge('maple_cells', [0, 1, 2, 3].map(v => g.twig(`maple_${v}`, { preset: 'maple', variant: v })))",
  pitfalls: ['Every cell of an atlas must use the same size, and bake\'s frame must be [-w/2, 0, w/2, h].', 'Coverage steering rebuilds the spray up to eight times: dense presets take a few seconds a cell.', 'cherry, cherry_bare, petal, azalea_flower and cedar carry three levels in wood (0 leaf, 0.5 petal, 1 wood).'],
  cook(ctx, _in, s) {
    const P = PL.TWIGS[s.preset], [w, h] = s.size.length ? s.size.map(x => x / CM) : P.size;
    if (!(w > 0 && h > 0)) ctx.fail('setting_range', `size must be two positive numbers (metres), got ${JSON.stringify(s.size)}.`);
    if (w > TWIG_MAX_SIZE / CM || h > TWIG_MAX_SIZE / CM) ctx.fail('setting_range', `size must be at most ${TWIG_MAX_SIZE} m a side, got ${JSON.stringify(s.size)}.`);
    const table = { maple: PL.MAPLE_SPRAYS, maple_bare: PL.MAPLE_SPRAYS, pine: PL.PINE, bamboo: PL.BAMBOO, cherry: PL.CHERRY, cherry_bare: PL.CHERRY, fern: PL.FERN, cedar: PL.CEDAR, petal: PL.PETALS }[s.preset];
    const sp = table ? { ...table[s.variant % table.length], ...s.shape } : null;
    let plan = null;
    const build = rich => {
      const shape = new PL.Shape(), rnd = new PL.Rnd(P.seed, s.seed, s.variant, rich + 100);
      if (s.preset === 'maple' || s.preset === 'maple_bare') PL.mapleSpray(shape, rnd, w, h, s.variant, rich, s.preset === 'maple_bare', sp);
      else if (s.preset === 'cherry' || s.preset === 'cherry_bare') PL.cherrySpray(shape, rnd, w, h, s.variant, rich, s.preset === 'cherry_bare', sp, s.shape.bloom ?? s.variant % 4 < 2);
      else if (s.preset === 'fern') plan = PL.fernFrond(shape, rnd, w, h, s.variant, rich, sp);
      else if (sp) P.build(shape, rnd, w, h, s.variant, rich, sp);
      else P.build(shape, rnd, w, h, s.variant, rich);
      return shape;
    };
    const range = s.coverage.length === 2 ? s.coverage : s.steer ? P.coverage : null;
    let rich = s.rich, shape = build(rich), cov = null;
    if (range) {
      const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'twig');
      const seen = new Map([[rich, coverageOf(shape, w, h, mem)]]), mid = (range[0] + range[1]) / 2;
      for (let it = 0; it < 8; it++) {
        const c = seen.get(rich);
        if (c >= range[0] && c <= range[1]) break;
        let next = rich + (c < range[0] ? 1 : -1);
        if (seen.has(next) || it === 7) { next = [...seen].reduce((b, e) => (Math.abs(e[1] - mid) < Math.abs(b[1] - mid) ? e : b))[0]; if (next !== rich) { rich = next; shape = build(rich); } break; }
        rich = next; shape = build(rich); seen.set(rich, coverageOf(shape, w, h, mem));
      }
      cov = seen.get(rich);
    }
    const g = shapeToGeometry(shape, { levels: P.levels, cell: s.cell >= 0 ? s.cell : s.variant });
    g.detail.twig = { preset: s.preset, variant: s.variant, size: [w * CM, h * CM], rich, levels: P.levels, ...(cov !== null ? { coverage: +cov.toFixed(4), range } : {}), points: g.pointCount, quads: g.primCount };
    if (plan) g.detail.twig.plan = { rachis: plan.rachis.map(([x, y, r]) => [x * CM, y * CM, r * CM]), pinnae: plan.pinnae.map(([fx, fy, tx, ty, L, arc, id, sd]) => [fx * CM, fy * CM, tx * CM, ty * CM, L * CM, arc, id, sd]), length: plan.length * CM };
    return g;
  },
};

// ------------------------------------------------------------------ leaf: one organ at the origin
const LEAVES = {
  maple: { size: 0.06, doc: 'palmate maple leaf, size = tip-to-tip width; lobes 7, 5 or 3, serrate' },
  cherry: { size: 0.095, doc: 'ovate serrate cherry leaf, size = length; width default 0.5 of it' },
  blossom: { size: 0.032, doc: 'cherry blossom facing +z: five notched petals, the eye, stamens, calyx and sepals; size = across' },
  petal: { size: 0.016, doc: 'one cherry petal, size = length' },
  bamboo: { size: 0.10, doc: 'lanceolate bamboo leaf with parallel veins on a short stalk, size = length; width default 0.13 of it' },
  azalea: { size: 0.03, doc: 'elliptic azalea leaf, size = length; width default 0.32 of it' },
  azalea_flower: { size: 0.046, doc: 'azalea flower facing +z: a funnel of five ruffled lobes, the upper speckled, stamens and style; size = across' },
  needles: { size: 0.11, doc: 'a pine fascicle: two needles in their sheath, size = needle length' },
  cedar: { size: 0.12, doc: 'a cedar branchlet clothed in awl-shaped needles, size = length' },
  frond: { size: 0.56, doc: 'a fern frond (rachis and pinnae in pairs), size = height of the cell it is built in (width a quarter); detail.leaf.plan' },
  pinna: { size: 0.05, doc: 'one fern pinna lying flat along +y, size = length' },
};
const leaf = {
  name: 'leaf', version: 1, category: 'grow',
  summary: `One leaf, flower, needle pair, branchlet or fern frond, modelled as geometry with veins as relief and thickness: ${Object.entries(LEAVES).map(([k, v]) => `${k} (${v.doc})`).join('; ')}. Its foot at the origin, pointing +y in the xy plane, upper face +z.`,
  inputs: { min: 0, max: 0 },
  settings: {
    preset: { type: 'enum', values: Object.keys(LEAVES), required: true },
    size: { type: 'number', default: 0, min: 0, max: LEAF_MAX_SIZE, doc: `Metres, at most ${LEAF_MAX_SIZE} (what it measures depends on the preset; 0: the preset's).` },
    width: { type: 'number', default: 0, min: 0, max: LEAF_MAX_SIZE, doc: `Blade width in metres, at most ${LEAF_MAX_SIZE} (cherry, bamboo, azalea; 0: the preset's share of the length).` },
    lobes: { type: 'int', default: 7, min: 3, max: 7, doc: 'maple: 7, 5 or 3 lobes.' },
    leafid: { type: 'number', default: 0.5, min: 0, max: 1 },
    seed: { type: 'int', default: 0 },
    shape: { type: 'object', default: {}, check: checkShape, doc: 'Overrides (numbers from -1000 to 1000, lists of them, words; at most 256 values). maple: slender, cut (sinus depth / lobe length), acum, tooth, fold, spread, jitter, shear, curl; petal: asp, notch, cup, hollow, wave, skew; frond: pairs, lean, bend, el0, droop; flowers: tilt.' },
  },
  writes: ['points: P (m), N, shade, leafid, wood, vein (1 on midribs and veins), thick, woodx', 'detail.leaf: preset, size, and for maple lobes and tips (m), for frond the plan'],
  example: "g.leaf('acer', { preset: 'maple', size: 0.06, lobes: 7 })",
  pitfalls: ['A maple leaf\'s size is its width from tip to tip, not its length.', 'Leaves are built flat and bent in z only (cupping, curl): seen from the front their outline is the flat blade\'s.'],
  cook(ctx, _in, s) {
    if (s.preset === 'maple' && ![3, 5, 7].includes(s.lobes)) ctx.fail('setting_range', `A maple leaf has 3, 5 or 7 lobes, not ${s.lobes}.`);
    const size = (s.size || LEAVES[s.preset].size) / CM, rnd = new PL.Rnd(4242, s.seed), sh = new PL.Shape(), o = [0, 0, 0], st = s.shape, lid = s.leafid;
    const detail = { preset: s.preset, size: size * CM };
    let levels = 2;
    switch (s.preset) {
      case 'maple': {
        const lobes = PL.mapleLeaf(sh, rnd, o, 0, size, lid, s.lobes, 0, 0, st.curl ?? 0, { st });
        detail.lobes = lobes.length; detail.tips = lobes.map(l => [l.tip[0] * CM, l.tip[1] * CM]); break;
      }
      case 'cherry': detail.veins = PL.cherryLeaf(sh, rnd, o, 0, 0, size, s.width ? s.width / CM : 0.5 * size, lid, 1).veins; break;
      case 'bamboo': PL.bambooLeaf(sh, rnd, o, 0, size, s.width ? s.width / CM : 0.13 * size, lid, 1); break;
      case 'azalea': PL.azaleaLeaf(sh, rnd, o, 0, 0, size, s.width ? s.width / CM : 0.32 * size, lid); break;
      case 'blossom': levels = 3; PL.cherryFlower(sh, rnd, [0, 0, 0.5], [0, Math.sin((st.tilt ?? 0) * Math.PI / 180), Math.cos((st.tilt ?? 0) * Math.PI / 180)], size, lid); break;
      case 'azalea_flower': levels = 3; PL.azaleaFlower(sh, rnd, [0, 0, 0.42 * size], [0, Math.sin((st.tilt ?? 0) * Math.PI / 180), Math.cos((st.tilt ?? 0) * Math.PI / 180)], size, lid); break;
      case 'petal': { levels = 3; const [P, t, u] = PL.petalMesh(rnd, size, { ...st, nr: 24, nc: 41 }); sh.grid(P, false, { shade: t.map(x => u.map(() => 0.56 + 0.3 * x)), leafid: lid, wood: 0.5, tau: 1 }); break; }
      case 'needles': PL.needlePair(sh, rnd, o, [0, 1, 0], size, 0.15, lid); break;
      case 'cedar': { const n = Math.max(5, Math.round(size / 0.7) + 2), C = [], T = []; for (let i = 0; i < n; i++) { C.push([0, size * i / (n - 1), 0]); T.push([0, 1, 0]); } PL.cedarRope(sh, rnd, C, T, lid, { r0: 0.2 }); break; }
      case 'pinna': PL.fernPinna(sh, rnd, o, 0, 0, size, lid, 0, 0, 0); break;
      case 'frond': {
        const plan = PL.fernFrond(sh, rnd, size / 4, size, s.seed, 0, { ...PL.FERN[s.seed % 4], ...st }), y0 = PL.STEM * size;
        for (let i = 1; i < sh.co.length; i += 3) sh.co[i] -= y0;   // its foot at the origin
        detail.plan = { rachis: plan.rachis.map(([x, y, r]) => [x * CM, (y - y0) * CM, r * CM]), pinnae: plan.pinnae.map(([fx, fy, tx, ty, L, arc, id, sd]) => [fx * CM, (fy - y0) * CM, tx * CM, (ty - y0) * CM, L * CM, arc, id, sd]) };
        detail.pairs = { ...PL.FERN[s.seed % 4], ...st }.pairs; break;
      }
    }
    const g = shapeToGeometry(sh, { levels });
    detail.points = g.pointCount; g.detail.leaf = detail;
    return g;
  },
};

export default [leaf, twig];
