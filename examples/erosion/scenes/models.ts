// The models the page instances by the hundred thousand: two conifers and two boulders, each a few hundred triangles at
// unit size (a tree is 1 tall with its foot at 0; a boulder about 1 across with its middle at 0).
// The conifers are grown (conifer), sized (treeskeleton) and given their needle sprays (needles); the crown is then wrapped
// in a shell that follows the sprays tier by tier, and the shell and the swept trunk are thinned (reduce).
// The boulders are the stone op's, thinned the same way.
//   daedala test scenes/models.ts
//   daedala render scenes/models.ts conifer_a --view front
import { graph } from 'daedala';

// A crown shell from needle cards: the furthest reach of the sprays in each sector (around) and band (up the tree),
// as rings of points joined into a closed surface from the lowest sprays to the leader's tip.
const shellCode = ({ input, params: q }) => {
  const c = input(1), n = c.n, P = c.P, ax = c.attr('axis'), sz = c.attr('size');
  let y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < n; i++) { y0 = Math.min(y0, P[i * 3 + 1]); y1 = Math.max(y1, P[i * 3 + 1]); }
  const A = q.around, B = q.bands, h = (y1 - y0) / B, r = new Float64Array(A * B);
  for (let i = 0; i < n; i++) for (const s of [-0.5, 0, 0.5]) {
    const x = P[i * 3] + ax[i * 3] * sz[i] * s, y = P[i * 3 + 1] + ax[i * 3 + 1] * sz[i] * s, z = P[i * 3 + 2] + ax[i * 3 + 2] * sz[i] * s;
    const b = Math.min(B - 1, Math.max(0, Math.floor((y - y0) / h))), a = Math.floor(((Math.atan2(z, x) / (2 * Math.PI)) + 1) % 1 * A) % A;
    r[b * A + a] = Math.max(r[b * A + a], Math.hypot(x, z));
  }
  // fill sectors no spray reached from their neighbours, then soften around (not up: the tiers stay)
  for (let b = 0; b < B; b++) for (let pass = 0; pass < 2; pass++) {
    const row = r.slice(b * A, b * A + A);
    for (let a = 0; a < A; a++) { const l = row[(a + A - 1) % A], m = row[a], rr = row[(a + 1) % A]; r[b * A + a] = Math.max(m * 0.7 + (l + rr) * 0.15, 0.6 * Math.max(l, rr)); }
  }
  // each band is a skirt: its rim (the sprays' reach, hanging a little) at the bottom, drawn in to a collar under the next
  // band's rim, so the crown reads as stacked tiers with shade under each
  const Pout = [], polys = [];
  for (let b = 0; b < B; b++) {
    const yb = y0 + b * h, nextR = b + 1 < B ? (k => r[(b + 1) * A + k]) : (() => 0);
    for (let a = 0; a < A; a++) { const t = (a + 0.5 * (b & 1)) / A * 2 * Math.PI, rad = Math.max(r[b * A + a], q.minR) * q.inflate; Pout.push(Math.cos(t) * rad, yb - q.droop * rad, Math.sin(t) * rad); }
    for (let a = 0; a < A; a++) { const t = (a + 0.5 * (b & 1)) / A * 2 * Math.PI, rad = Math.max(q.collar * Math.max(r[b * A + a], nextR(a)), q.minR); Pout.push(Math.cos(t) * rad, yb + h * 0.92, Math.sin(t) * rad); }
  }
  const ring = (k, a) => k * A + ((a % A) + A) % A, R = 2 * B;
  const top = Pout.length / 3; Pout.push(0, y1 + q.tip, 0);
  const bot = Pout.length / 3; Pout.push(0, y0 - h * 0.1, 0);
  for (let k = 0; k + 1 < R; k++) for (let a = 0; a < A; a++) {
    // rings 2b and 2b + 1 share band b's twist; the collar of b and the rim of b + 1 are offset by half a sector
    const sh = (k & 1) && ((k >> 1) & 1) === 0 ? 1 : 0, sh2 = (k & 1) && ((k >> 1) & 1) === 1 ? -1 : 0;
    const i0 = ring(k, a), i1 = ring(k, a + 1), j0 = ring(k + 1, a + sh + sh2), j1 = ring(k + 1, a + 1 + sh + sh2);
    polys.push([i0, j0, i1], [i1, j0, j1]);
  }
  for (let a = 0; a < A; a++) { polys.push([ring(R - 1, a), top, ring(R - 1, a + 1)]); polys.push([ring(0, a), ring(0, a + 1), bot]); }
  return { P: Pout, polys };
};

// One model: its points scaled to unit size and lifted, its triangles tagged with the part name (the glTF node), wood 1 on
// the trunk and 0 on the crown or the stone.
const tagCode = ({ input, params: q }) => {
  const P = [], polys = [], wood = [], parts = [];
  for (let k = 1; k <= q.inputs; k++) {
    const g = input(k).geo, base = P.length / 3, src = g.P;
    for (let i = 0; i < g.pointCount; i++) { P.push(src[i * 3] * q.scale, Math.max((src[i * 3 + 1] + q.lift) * q.scale, q.floor), src[i * 3 + 2] * q.scale); wood.push(k === q.woodInput ? 1 : 0); }
    for (let p = 0; p < g.primCount; p++) {
      if (!g.primClosed[p]) continue;
      const poly = []; for (let v = g.primStart[p]; v < g.primStart[p + 1]; v++) poly.push(base + g.vertPoint[v]);
      polys.push(poly); parts.push(q.part);
    }
  }
  return { P, polys, attribs: { wood: { type: 'f32', data: wood } }, primAttribs: { part: { type: 'str', data: parts } } };
};

export function buildConifer(g, name, { species, height, seed, around = 9, bands = 9, crownTris = 200, lowTris = 52 }) {
  return g.once(name, () => {
    const grown = g.conifer(`${name}_grown`, [], { species, height, seed });
    const curves = g.treeskeleton(`${name}_wood`, grown, { baseRadius: height / 70 });
    const nodes = g.treeskeleton(`${name}_nodes`, grown, { baseRadius: height / 70, output: 'graph' });
    const cards = g.needles(`${name}_sprays`, nodes, { style: 'spray', size: [0.6, 1.0], layers: 1, seed });
    const shell = g.generate(`${name}_shell`, [cards], { params: { around, bands, droop: 0.28, tip: 0.4, minR: 0.25, inflate: 1.12, collar: 0.5 }, code: shellCode });
    const crown = g.reduce(`${name}_crown`, shell, { triangles: crownTris });
    const bole = g.blast(`${name}_bole_curve`, curves, { select: 'order > 0', class: 'prim' });
    const tube = g.sweep(`${name}_bole`, bole, { divisions: 5 }), trunk = g.reduce(`${name}_trunk`, tube, { triangles: 40 });
    const model = g.normal(name, g.generate(`${name}_tagged`, [crown, trunk], { params: { inputs: 2, woodInput: 2, scale: 1 / height, lift: 0, floor: 0, part: name }, code: tagCode }));
    // the far copy: the same shell and trunk thinned to a fifth
    const crownLo = g.reduce(`${name}_crown_lo`, shell, { triangles: lowTris }), trunkLo = g.reduce(`${name}_trunk_lo`, tube, { triangles: 8 });
    const lo = g.normal(`${name}_lo`, g.generate(`${name}_lo_tagged`, [crownLo, trunkLo], { params: { inputs: 2, woodInput: 2, scale: 1 / height, lift: 0, floor: 0, part: `${name}_lo` }, code: tagCode }));
    return { grown, cards, shell, crown, trunk, model, lo };
  });
}

export function buildBoulder(g, name, { seed, tris = 140 }) {
  return g.once(name, () => {
    const at = g.points(`${name}_at`, { positions: [[0, 0, 0]], attribs: { kind: [0], size: [1], seed: [seed], squash: [0.8] } });
    const stone = g.stone(`${name}_stone`, at, { split_points: false, density: 0 });
    const low = g.reduce(`${name}_low`, stone, { triangles: tris });
    const model = g.normal(name, g.generate(`${name}_tagged`, [low], { params: { inputs: 1, woodInput: 0, scale: 1, lift: 0.12, floor: -1, part: name }, code: tagCode }));
    const lo = g.normal(`${name}_lo`, g.generate(`${name}_lo_tagged`, [g.reduce(`${name}_far`, stone, { triangles: 36 })], { params: { inputs: 1, woodInput: 0, scale: 1, lift: 0.12, floor: -1, part: `${name}_lo` }, code: tagCode }));
    return { stone, low, model, lo };
  });
}

export function buildModels(g) {
  return g.once('models', () => ({
    conifer_a: buildConifer(g, 'conifer_a', { species: 'douglas', height: 18, seed: 3 }),
    conifer_b: buildConifer(g, 'conifer_b', { species: 'subalpine', height: 14, seed: 8, around: 8, bands: 8, crownTris: 160, lowTris: 48 }),
    boulder_a: buildBoulder(g, 'boulder_a', { seed: 11 }),
    boulder_b: buildBoulder(g, 'boulder_b', { seed: 23 }),
  }));
}

export default graph('erosion-models', g => {
  const m = buildModels(g);
  for (const k of ['conifer_a', 'conifer_b']) {
    const t = m[k];
    // the shell holds the sprays: it is one closed surface, a tree tall, as wide as the crown
    g.assert(`${k}_shell_closed`, t.crown, { expect: ['mesh.openEdges == 0', 'mesh.nonManifoldEdges == 0', 'prims <= 220'], values: ['prims', 'bbox.size'] });
    g.assert(`${k}_unit_height`, t.model, { expect: ['within(bbox.max.y, 1, 0.08)', 'bbox.min.y > -0.02', 'bbox.size.x > 0.14', 'bbox.size.x < 0.6', 'prims < 300'], values: ['bbox', 'prims'] });
    g.assert(`${k}_far_copy`, t.lo, { expect: ['prims <= 64', 'within(bbox.max.y, 1, 0.12)'], values: ['prims', 'bbox.size'] });
  }
  for (const k of ['boulder_a', 'boulder_b']) {
    g.assert(`${k}_closed_low`, m[k].low, { expect: ['mesh.openEdges == 0', 'prims <= 140'], values: ['prims', 'bbox.size'] });
    g.assert(`${k}_size`, m[k].model, { expect: ['bbox.size.x > 0.5', 'bbox.size.x < 1.2', 'bbox.size.y > 0.3'], values: ['bbox.size'] });
    g.assert(`${k}_far_copy`, m[k].lo, { expect: ['prims <= 36'], values: ['prims'] });
  }
  g.output(...Object.values(m).flatMap(x => [x.model, x.lo]));
});
