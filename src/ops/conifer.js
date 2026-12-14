// Conifers: trees that grow from the top. A leader that dominates, branches in whorls round it (one whorl a year), each
// branch flattened into sprays of side shoots; the crown's outline set by the species. Grown as a graph (points with parent,
// like colonize's), so treeskeleton sizes it and sweeps it; then needles puts foliage on its thin shoots, and fuel says what
// each piece would burn as.
import { Geometry } from '../geo/geometry.js';
import { GEO_LIMITS, loopGuard, nodeMemory, overLimit, plannedFits } from '../geo/limits.js';
import { fail } from '../errors.js';
import { codeHelpers } from './code.js';

// Species presets. Heights in metres, angles in degrees from straight up. profile: the crown's outline from its base (0) to
// the top (1), as the share of crownRadius a branch reaches there.
export const CONIFERS = {
  // a tall forest fir: a dense cone of layered boughs, level then drooping with upturned tips, needles all along the shoots
  douglas: { height: 32, crownBase: 0.32, crownRadius: 0.17, whorl: 0.58, perWhorl: [5, 7], between: 3, angleTop: 48, angleBottom: 98, droop: 0.62, upturn: 0.35,
    side: 0.18, sideAngle: 52, sideLength: 0.46, sideFlat: 0.8, tertiary: 0.46, deadZone: 0.16, deadShare: 0.3, profile: 'cone', wander: 0.02, foliage: 'spray', needle: 0.03 },
  // an old pine: a clear straight trunk, an open crown on the upper half (flat-topped, a few heavy limbs that turn up),
  // needles in long tufts at the ends of the shoots
  ponderosa: { height: 30, crownBase: 0.5, crownRadius: 0.2, whorl: 0.9, perWhorl: [3, 4], between: 0, angleTop: 40, angleBottom: 82, droop: 0.3, upturn: 0.55,
    side: 0.42, sideAngle: 46, sideLength: 0.38, sideFlat: 0.45, tertiary: 0.5, deadZone: 0.12, deadShare: 0.25, profile: 'dome', wander: 0.035, foliage: 'tuft', needle: 0.2, skip: 0.35 },
  // a high-country fir: a narrow, dense spire to the ground, the lower boughs sweeping down
  subalpine: { height: 20, crownBase: 0.04, crownRadius: 0.095, whorl: 0.4, perWhorl: [5, 6], between: 2, angleTop: 40, angleBottom: 112, droop: 0.65, upturn: 0.15,
    side: 0.14, sideAngle: 55, sideLength: 0.48, sideFlat: 0.85, tertiary: 0.42, deadZone: 0.03, deadShare: 0.15, profile: 'spire', wander: 0.015, foliage: 'spray', needle: 0.025 },
  // a thin straight pine of dense stands: a long bare pole, a short crown at the top
  lodgepole: { height: 24, crownBase: 0.62, crownRadius: 0.1, whorl: 0.55, perWhorl: [3, 5], between: 0, angleTop: 45, angleBottom: 88, droop: 0.25, upturn: 0.4,
    side: 0.3, sideAngle: 48, sideLength: 0.35, sideFlat: 0.5, tertiary: 0, deadZone: 0.2, deadShare: 0.5, profile: 'cone', wander: 0.012, foliage: 'tuft', needle: 0.05 },
  // a young conifer of any of them: a cone to the ground, branches angled up
  sapling: { height: 2.5, crownBase: 0.02, crownRadius: 0.2, whorl: 0.24, perWhorl: [5, 6], between: 1, angleTop: 40, angleBottom: 84, droop: 0.2, upturn: 0.25,
    side: 0.07, sideAngle: 52, sideLength: 0.5, sideFlat: 0.7, tertiary: 0.35, deadZone: 0, deadShare: 0, profile: 'cone', wander: 0.02, foliage: 'spray', needle: 0.025 },
  // a dead standing tree: its top snapped off, the lower limbs gone, stubs and a few bare grey limbs left
  snag: { height: 26, crownBase: 0.35, crownRadius: 0.13, whorl: 0.8, perWhorl: [2, 4], between: 0, angleTop: 50, angleBottom: 90, droop: 0.2, upturn: 0.2,
    side: 0.5, sideAngle: 50, sideLength: 0.25, sideFlat: 0.5, tertiary: 0, deadZone: 0.25, deadShare: 1, profile: 'cone', wander: 0.03, foliage: 'none', needle: 0, broken: 0.72, stubs: 0.55 },
};

const PROFILES = {
  cone: t => Math.max(0, 1 - t) ** 0.95,
  spire: t => Math.max(0, 1 - t) ** 1.25 * (1 - 0.25 * Math.exp(-t * 25)),
  // widest about a third of the way up, flat-topped (an old pine's)
  dome: t => Math.max(0, Math.sin(Math.PI * Math.min(1, 0.18 + t * 0.9)) ** 0.6 * (1 - 0.35 * t)),
};

// overrides: only a preset's own values, each of its kind and within reach of any tree (whorl is the spacing every year's
// whorl is stepped down by: at least 5 cm, or the whorls never end)
const PRESET_KEYS = new Set(Object.values(CONIFERS).flatMap(c => Object.keys(c)));
const OVERRIDE_RANGE = { whorl: [0.05, 100], between: [0, 16], height: [0, 500], needle: [0, 10] };
const FOLIAGE = ['spray', 'tuft', 'none'];
function checkOverrides(v, key, op, node) {
  const bad = m => fail('setting_value', `${op.name} setting '${key}' (node '${node}'): ${m}.`, { node, op: op.name, hint: `Preset values: ${[...PRESET_KEYS].join(', ')}.` });
  for (const [k, x] of Object.entries(v)) {
    if (!PRESET_KEYS.has(k)) bad(`'${k}' is not a preset value`);
    if (k === 'profile') { if (typeof x !== 'string' || !Object.hasOwn(PROFILES, x)) bad(`profile must be one of ${Object.keys(PROFILES).join(', ')}`); continue; }
    if (k === 'foliage') { if (!FOLIAGE.includes(x)) bad(`foliage must be one of ${FOLIAGE.join(', ')}`); continue; }
    if (k === 'perWhorl') { if (!Array.isArray(x) || x.length !== 2 || !x.every(n => Number.isInteger(n) && n >= 0 && n <= 32)) bad('perWhorl must be [least, most], whole numbers from 0 to 32'); continue; }
    const [lo, hi] = OVERRIDE_RANGE[k] ?? [-1000, 1000];
    if (typeof x !== 'number' || !Number.isFinite(x) || x < lo || x > hi) bad(`'${k}' must be a number from ${lo} to ${hi}, got ${JSON.stringify(x)}`);
  }
  return { ...v };
}

const norm = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

const conifer = {
  name: 'conifer', version: 2, category: 'grow',
  summary: 'Grow a conifer as a graph of points with parent: a leader that dominates, branches in whorls (one a year, golden-angle offsets, a few small ones between), each branch curving from its whorl angle under its weight and turning up at the tip, with side shoots and their own in a flattened spray; the crown outline, its base, dead limbs below the live crown and self-pruned bole by species. Presets: douglas, ponderosa, subalpine, lodgepole, sapling, snag. Feed it to treeskeleton (radii, curves), then needles.',
  inputs: { min: 0, max: 1, doc: 'Optional points to grow at (one tree per point; attributes height, seed, species (i32 index into the species setting\'s list) override the settings).' },
  settings: {
    species: { type: 'string', default: 'douglas', doc: `A preset: ${Object.keys(CONIFERS).join(', ')}.` },
    height: { type: 'number', default: 0, min: 0, doc: 'Tree height (m); 0: the preset\'s.' },
    at: { type: 'vec3', default: [0, 0, 0], doc: 'Where the trunk starts (with no input).' },
    step: { type: 'number', default: 0, min: 0, doc: 'Segment length (m); 0: height / 120 (at least 0.08).' },
    overrides: { type: 'object', default: {}, check: checkOverrides, doc: 'Any preset value replaced, e.g. { crownBase: 0.2, droop: 0.8 } (numbers within reach of a tree: whorl at least 0.05 m, between 0 to 16, perWhorl 0 to 32).' },
    lean: { type: 'vec2', default: [0, 0], doc: 'How far the top leans (x, z as a share of height).' },
    seed: { type: 'int', default: 0 },
  },
  reads: ['points: P, height?, seed?'], writes: ['P', 'parent (i32)', 'order (i32: 0 trunk, 1 limb, 2 side shoot, 3 its side shoot)', 'age (i32: years since the shoot grew)', 'dead (i32: 1 a dead limb, no needles)', 'branch (i32: the limb a point belongs to, -1 the trunk)', 'tree (i32)', 'whorl (i32)', 'detail.conifer'],
  example: "const g0 = g.conifer('fir', [], { species: 'douglas', height: 30, seed: 3 }); g.treeskeleton('fir_wood', g0, { baseRadius: 0.35, trunkNodes: -1 })",
  pitfalls: ['treeskeleton sizes the wood: give it baseRadius about height / 80 for forest-grown trees (thicker for open-grown pines).', 'With several trees in one graph, treeskeleton treats them as one: grow one tree per node for sizing.'],
  cook(ctx, inputs, s) {
    const base = CONIFERS[s.species];
    if (!base) ctx.fail('setting_value', `Unknown species '${s.species}'.`, { hint: `One of: ${Object.keys(CONIFERS).join(', ')}.` });
    const sp = { ...base, ...s.overrides };
    if (!PROFILES[sp.profile]) ctx.fail('setting_value', `Unknown crown profile '${sp.profile}'.`, { hint: Object.keys(PROFILES).join(', ') });
    const at = inputs[0];
    const trees = [];
    if (at && at.pointCount) {
      const A = n => (at.points.has(n) ? at.points.data(n) : null), H = A('height'), S = A('seed');
      for (let i = 0; i < at.pointCount; i++) trees.push({ base: [at.P[i * 3], at.P[i * 3 + 1], at.P[i * 3 + 2]], height: H ? H[i] : (s.height || sp.height), seed: S ? Math.round(S[i]) : s.seed + i * 101 });
    } else trees.push({ base: s.at, height: s.height || sp.height, seed: s.seed });
    const P = [], parent = [], order = [], age = [], dead = [], branch = [], tree = [], whorl = [];
    let limbs = 0, sides = 0;
    for (let t = 0; t < trees.length; t++) {
      const T = trees[t], H = T.height, { randf, noise, curl } = codeHelpers(T.seed), r = (k) => randf(k * 1.618 + 0.37);
      const step = s.step || Math.max(0.08, H / 120);
      // (checked as it grows: the trees never hold more points than the node may have)
      const most = ctx.limits?.points ?? GEO_LIMITS.points;
      const add = (p, par, o, a, d, b, w) => { if (P.length >= most) overLimit(`conifer: more than ${most} points (GEO_LIMITS.points)`, 'A larger step, fewer or smaller trees, or fewer whorls.'); P.push(p); parent.push(par); order.push(o); age.push(a); dead.push(d); branch.push(b); tree.push(t); whorl.push(w); return P.length - 1; };
      // the trunk: straight-ish, wandering a little, leaning; broken off for a snag
      const top = sp.broken ? H * (sp.broken + (r(1) - 0.5) * 0.1) : H;
      const n0 = P.length, nt = Math.max(2, Math.round(top / step));
      // (the trunk's points, before the first is made: a step far finer than the tree asks for more than a node holds)
      plannedFits(ctx.limits, { points: n0 + nt + 1 }, `conifer (a trunk of ${nt} steps)`);
      let prev = -1;
      const trunkAt = y => {   // the trunk's centre at height y
        const f = y / H, w = sp.wander * H;
        return [T.base[0] + s.lean[0] * H * f * f + (noise(y * 0.08, 1.3, T.seed) - 0.5) * w * f, T.base[1] + y, T.base[2] + s.lean[1] * H * f * f + (noise(y * 0.08, 7.9, T.seed) - 0.5) * w * f];
      };
      for (let k = 0; k <= nt; k++) { const y = top * k / nt; prev = add(trunkAt(y), prev, 0, Math.round((H - y) / sp.whorl), sp.broken ? 1 : 0, -1, -1); }
      const trunkIndex = y => n0 + Math.max(0, Math.min(nt, Math.round(y / top * nt)));
      // whorls from the top down: one a year; below the live crown, dead limbs; below those the bole is clean
      const crownY = H * sp.crownBase, deadY = Math.max(0, crownY - H * sp.deadZone), R = sp.crownRadius * H;
      let golden = r(2) * Math.PI * 2;
      const whorlYs = [], guard = loopGuard('conifer: whorls down the trunk', 1 << 16);
      if (!(sp.whorl > 0) || !Number.isFinite(H)) ctx.fail('setting_range', `A tree ${H} m tall with whorls ${sp.whorl} m apart has no whorls to grow.`);
      for (let y = H - sp.whorl * (0.5 + r(3)), k = 0; y > deadY; y -= sp.whorl * (0.75 + 0.5 * r(k * 3 + 11)), k++) { guard(); whorlYs.push(y); }
      whorlYs.forEach((wy, wi) => {
        if (wy > top - 0.05) return;
        const isDead = wy < crownY || !!sp.broken;
        const yearsOld = wi + 1, rel = Math.max(0, Math.min(1, (wy - crownY) / (H - crownY)));
        const count = Math.round(sp.perWhorl[0] + (sp.perWhorl[1] - sp.perWhorl[0]) * r(wi * 7 + 5));
        golden += 2.39996 + (r(wi * 7 + 6) - 0.5) * 0.6;
        const list = [];
        for (let b = 0; b < count; b++) list.push([wy, golden + b * 2 * Math.PI / count + (r(wi * 31 + b) - 0.5) * 0.7, 1]);
        // small branches between whorls on some species
        for (let b = 0; b < sp.between; b++) list.push([wy - sp.whorl * (0.3 + 0.4 * r(wi * 13 + b)), r(wi * 17 + b) * Math.PI * 2, 0.45]);
        for (const [y0, az, scale] of list) {
          if (sp.skip && r(y0 * 13.1 + az) < sp.skip * (1 - rel * 0.5)) continue;   // open crowns: some limbs never grew or broke off long ago
          const limbDead = isDead || r(y0 * 5.3 + az * 3.1) < sp.deadShare * (1 - rel) * (1 - rel) * 0.6;
          let L = R * PROFILES[sp.profile](rel) * scale * (0.75 + 0.5 * r(y0 * 3.7 + az));
          if (isDead) L = (sp.stubs ?? 0.6) * R * PROFILES[sp.profile](0) * (0.25 + 0.6 * r(y0 * 9.1 + az)) * (sp.broken ? 1 : 0.7);
          L = Math.min(L, (H - y0) * 1.15 + 0.3);   // a young whorl near the top is short
          if (L < step * 1.5) continue;
          const theta = (sp.angleTop + (sp.angleBottom - sp.angleTop) * (1 - rel) + (r(y0 + az) - 0.5) * 12) * Math.PI / 180;
          const out = [Math.cos(az), 0, Math.sin(az)];
          let d = norm([out[0] * Math.sin(theta), Math.cos(theta), out[2] * Math.sin(theta)]);
          const id = limbs++, w = whorlYs.indexOf(y0);
          let p = trunkAt(y0), par = trunkIndex(y0), pts = [];
          const ns = Math.max(2, Math.round(L / step));
          for (let k = 1; k <= ns; k++) {
            const f = k / ns;
            // weight bends the limb down as it goes; near the tip it turns up again toward the light
            const bend = (sp.droop * (isDead ? 0.4 : 1) * 2.2 * step / L) * (1 - f * 0.4);
            d = norm([d[0], d[1] - bend + (f > 0.6 ? sp.upturn * 3.2 * step / L : 0), d[2]]);
            const c = curl(p[0] * 0.6 + T.seed, p[1] * 0.6, p[2] * 0.6);
            d = norm([d[0] + c[0] * 0.08, d[1] + c[1] * 0.04, d[2] + c[2] * 0.08]);
            p = [p[0] + d[0] * step, p[1] + d[1] * step, p[2] + d[2] * step];
            par = add(p, par, 1, Math.max(0, Math.round(yearsOld * (1 - f))), limbDead ? 1 : 0, id, w);
            pts.push([par, d.slice(), f]);
          }
          if (isDead && (sp.stubs ?? 0) > 0 && !sp.broken) continue;   // stubs: no side shoots
          // side shoots, alternating left and right, flattened into the limb's spray; on big limbs their own side shoots too
          const side0 = norm(cross(pts[0][1], [0, 1, 0]));
          let alt = r(az * 3.3) < 0.5 ? 1 : -1, last = -1;
          const sp2 = Math.max(step * 1.2, sp.whorl * sp.side * (H / 30) ** 0.3);
          let walked = 0;
          for (let k = 0; k < pts.length; k++) {
            walked += step;
            const f = pts[k][2];
            if (f < 0.12 || walked < sp2 || k === pts.length - 1) continue;
            walked = 0; alt = -alt;
            const [pi, dl] = pts[k], sideV = norm(cross(dl, [0, 1, 0])), flat = sp.sideFlat;
            const sideDir = norm([sideV[0] * alt, sideV[1] * alt, sideV[2] * alt]);
            const a = (sp.sideAngle + (r(pi * 1.1) - 0.5) * 16) * Math.PI / 180;
            let dd = norm([dl[0] * Math.cos(a) + sideDir[0] * Math.sin(a), dl[1] * Math.cos(a) * (1 - flat) + (r(pi * 2.3) - 0.6) * 0.25 * (1 - flat), dl[2] * Math.cos(a) + sideDir[2] * Math.sin(a)]);
            const L2 = L * sp.sideLength * Math.pow(1 - f, 0.55) * (0.7 + 0.6 * r(pi * 0.7));
            const n2 = Math.max(1, Math.round(L2 / (step * 0.7)));
            if (L2 < step * 0.5) continue;
            let q = P[pi], qp = pi, spts = [];
            for (let j = 1; j <= n2; j++) {
              dd = norm([dd[0], dd[1] - sp.droop * 0.5 * step / Math.max(L2, 0.3), dd[2]]);
              q = [q[0] + dd[0] * step * 0.7, q[1] + dd[1] * step * 0.7, q[2] + dd[2] * step * 0.7];
              qp = add(q, qp, 2, Math.max(0, Math.round(yearsOld * (1 - f) * (1 - j / n2))), limbDead ? 1 : 0, id, w);
              spts.push([qp, dd.slice(), j / n2]);
            }
            sides++;
            last = pi;
            // tertiary shoots on the longer side shoots
            if (sp.tertiary > 0 && spts.length > 3) {
              let alt3 = 1;
              for (let j = 1; j < spts.length - 1; j += 2) {
                alt3 = -alt3;
                const [qi, dq, g] = spts[j], sv = norm(cross(dq, [0, 1, 0]));
                let d3 = norm([dq[0] * 0.6 + sv[0] * alt3 * 0.8, dq[1] * 0.3, dq[2] * 0.6 + sv[2] * alt3 * 0.8]);
                const L3 = L2 * sp.tertiary * (1 - g) * (0.7 + 0.6 * r(qi * 0.9));
                if (L3 < step * 0.4) continue;
                const n3 = Math.max(1, Math.round(L3 / (step * 0.5)));
                let u = P[qi], up = qi;
                for (let m = 1; m <= n3; m++) { u = [u[0] + d3[0] * step * 0.5, u[1] + d3[1] * step * 0.5, u[2] + d3[2] * step * 0.5]; up = add(u, up, 3, 0, limbDead ? 1 : 0, id, w); }
              }
            }
          }
          void last; void side0;
        }
      });
    }
    const g = Geometry.fromPositions(Float32Array.from(P.flat()));
    for (const [k, v] of Object.entries({ parent, order, age, dead, branch, tree, whorl })) g.points.set(k, 'i32', 1, Int32Array.from(v));
    const segs = []; for (let i = 0; i < P.length; i++) if (parent[i] >= 0) segs.push([parent[i], i]);
    g.setPolys(segs, false);
    g.detail.conifer = { trees: trees.length, nodes: P.length, limbs, sideShoots: sides, species: s.species, height: trees[0].height };
    return g;
  },
};

// Foliage on the thin shoots of a sized graph (treeskeleton's output 'graph' with pscale, parent, mainc, order; dead points
// carry none). 'spray': flat cards lying along the shoots (firs: needles all round, the spray seen from above), 'tuft': crossed
// cards at the shoot tips, pointing out and up (pines: needles in bundles at the ends of the twigs). Each card: P (its base),
// axis (along the card), N (its face), size (m), variant, h (height up the tree, 0..1), path; and for shading the crown as
// a mass, not as single cards: depth (0 on the crown's outside at that height, 1 at the trunk: darker inside, where little
// light gets in) and Nc (the crown's own normal there: out from the trunk, turning up toward the top).
const needles = {
  name: 'needles', version: 2, category: 'grow',
  summary: "Needles on a sized conifer graph: flat sprays along the thin shoots (firs) or crossed tufts at their tips (pines), as cards (points with axis, N, size, variant, h, and depth and Nc for shading the crown as a mass): to be drawn as textured quads. Dead limbs carry none.",
  inputs: { min: 1, max: 1, doc: "A sized graph: treeskeleton output 'graph' (pscale, parent, mainc), with conifer's dead and order." },
  settings: {
    style: { type: 'enum', values: ['spray', 'tuft'], default: 'spray' },
    shoot: { type: 'number', default: 0.012, min: 0, doc: 'Wood thinner than this (radius, m) carries foliage.' },
    size: { type: 'vec2', default: [0.35, 0.55], doc: 'Card length range (m).' },
    every: { type: 'number', default: 0.22, min: 0.01, doc: 'Spacing of sprays along a shoot (m); tufts sit at tips and every this far back.' },
    layers: { type: 'int', default: 1, min: 1, max: 4, doc: 'Sprays: cards at each place along a shoot, fanned round it (the foliage has depth, as real sprays overlap); 1 lies flat.' },
    tuftCards: { type: 'int', default: 2, min: 2, max: 5, doc: 'Tufts: cards crossed at each tip (2 a cross, more a star: the dense brush of a pine).' },
    budget: { type: 'int', max: 1 << 24, default: 0, min: 0, doc: 'At most this many cards (each kept with the same chance); 0: no limit.' },
    variants: { type: 'int', max: 10000, default: 4, min: 1 },
    seed: { type: 'int', default: 0 },
  },
  reads: ['P', 'pscale', 'parent', 'mainc?', 'dead?', 'order?', 'tree?'], writes: ['P', 'axis (f32x3)', 'N (f32x3)', 'size', 'variant', 'h', 'path', 'order', 'depth', 'Nc (f32x3)'],
  example: "g.needles('fir_needles', firNodes, { style: 'spray', size: [0.35, 0.55], layers: 2 })",
  cook(ctx, [gr], s) {
    for (const a of ['pscale', 'parent']) if (!gr.points.has(a)) ctx.fail('missing_attribute', `needles needs ${a} (treeskeleton output 'graph').`);
    const { randf } = codeHelpers(s.seed), n = gr.pointCount, Pn = gr.P, rad = gr.points.data('pscale'), par = gr.points.data('parent');
    const A = k => (gr.points.has(k) ? gr.points.data(k) : null), dead = A('dead'), path = A('path'), ord = A('order');
    let y0 = Infinity, y1 = -Infinity; for (let i = 0; i < n; i++) { y0 = Math.min(y0, Pn[i * 3 + 1]); y1 = Math.max(y1, Pn[i * 3 + 1]); }
    const mem = ctx.reserve ? ctx : nodeMemory(ctx.limits, 'needles');
    const kids = mem.alloc(Int32Array, n, "the points' children"); for (let i = 0; i < n; i++) if (par[i] >= 0) kids[par[i]]++;
    const at = i => [Pn[i * 3], Pn[i * 3 + 1], Pn[i * 3 + 2]];
    const out = { P: [], axis: [], N: [], size: [], variant: [], h: [], path: [], order: [], tree: [] };
    const treeOf = A('tree');
    // (each card counted before it is made: nineteen numbers in plain arrays (these, then depth and Nc) and its place in the
    // list of those kept, eight bytes each; budget thins them only once they are all made)
    const push = (p, ax, nr, size, i, c) => {
      mem.reserve(2 * 20, 'the cards (plain arrays, twenty numbers a card)');
      out.tree.push(treeOf ? treeOf[i] : 0); out.P.push(...p); out.axis.push(...ax); out.N.push(...nr); out.size.push(size); out.variant.push(Math.floor(randf(i * 3.7 + c) * s.variants));
      out.h.push((p[1] - y0) / Math.max(1e-6, y1 - y0)); out.path.push(path ? path[i] : 0); out.order.push(ord ? ord[i] : 0);
    };
    // distance along the shoot from its tip (so sprays are spaced and tufts sit at the tips)
    const fromTip = mem.alloc(Float64Array, n, 'the distances from the tips').fill(-1);
    for (let i = n - 1; i >= 0; i--) { if (kids[i] === 0) fromTip[i] = 0; const p = par[i]; if (p >= 0 && fromTip[i] >= 0) { const d = Math.hypot(Pn[i * 3] - Pn[p * 3], Pn[i * 3 + 1] - Pn[p * 3 + 1], Pn[i * 3 + 2] - Pn[p * 3 + 2]); const v = fromTip[i] + d; if (fromTip[p] < 0 || v < fromTip[p]) fromTip[p] = v; } }
    for (let i = 1; i < n; i++) {
      if (rad[i] > s.shoot || (dead && dead[i]) || par[i] < 0) continue;
      const p = at(i), q = at(par[i]), t = norm([p[0] - q[0], p[1] - q[1], p[2] - q[2]]);
      const ft = fromTip[i];
      if (s.style === 'spray') {
        // one spray every so often along the shoot, lying along it, the face turned up (a little rolled)
        const phase = randf(i * 0.71) * s.every;
        if (Math.floor((ft + phase) / s.every) === Math.floor((ft + phase + Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])) / s.every) && kids[i] !== 0) continue;
        const size = s.size[0] + (s.size[1] - s.size[0]) * randf(i * 1.3) ** 1.5;
        const side = norm(cross(t, [0, 1, 0]));
        let nr = norm(cross(side, t));
        const roll = (randf(i * 2.9) - 0.5) * 0.9;
        nr = norm([nr[0] + side[0] * roll, nr[1] + side[1] * roll, nr[2] + side[2] * roll]);
        const ax = norm([t[0], t[1] * 0.6 - 0.08 * randf(i * 5.1), t[2]]);
        push([p[0] - ax[0] * size * 0.25, p[1] - ax[1] * size * 0.25, p[2] - ax[2] * size * 0.25], ax, nr, size, i, 0);
        // more layers: the same place fanned round the shoot (rolled either way and a little up or down), a bit smaller
        for (let L = 1; L < s.layers; L++) {
          const sgn = L % 2 ? 1 : -1, a = sgn * (0.5 + 0.35 * randf(i * 7.3 + L)), c = Math.cos(a), sn = Math.sin(a);
          // rotate the face about the card's axis by a (Rodrigues; the face is perpendicular to the axis)
          const ac = cross(ax, nr), n2 = norm([nr[0] * c + ac[0] * sn, nr[1] * c + ac[1] * sn, nr[2] * c + ac[2] * sn]);
          const dip = (randf(i * 3.3 + L) - 0.55) * 0.5, ax2 = norm([ax[0], ax[1] + dip, ax[2]]), sz = size * (0.8 + 0.15 * randf(i * 9.1 + L));
          const off = (randf(i * 2.2 + L) - 0.5) * size * 0.3;
          push([p[0] - ax2[0] * sz * 0.2 + side[0] * off, p[1] - ax2[1] * sz * 0.2 - 0.02 * L, p[2] - ax2[2] * sz * 0.2 + side[2] * off], ax2, n2, sz, i, L);
        }
      } else {
        // tufts: at each tip, and further back on the shoot now and then (last years' needles)
        const isTip = kids[i] === 0, back = !isTip && ft < s.every && randf(i * 4.1) < 0.3;
        if (!isTip && !back) continue;
        const size = (s.size[0] + (s.size[1] - s.size[0]) * randf(i * 1.3)) * (isTip ? 1 : 0.8);
        const up = norm([t[0], t[1] + 0.55, t[2]]);
        const yaw = randf(i * 5.5) * Math.PI;
        const base = [p[0] - up[0] * size * 0.3, p[1] - up[1] * size * 0.3, p[2] - up[2] * size * 0.3];
        // the cards crossed about the shoot, evenly round it (two: a cross; more: a star)
        for (let c = 0; c < s.tuftCards; c++) { const a = yaw + c * Math.PI / s.tuftCards; push(base, up, norm(cross(up, [Math.cos(a), 0, Math.sin(a)])), size, i, c); }
      }
    }
    let m = out.size.length;
    // the crown's shape at each height, per tree: how far out its foliage reaches (the outermost cards in bands of height,
    // smoothed with the bands either side); depth is how far in from that a card is, Nc the outward normal there
    const roots = new Map();
    for (let i = 0; i < n; i++) if (par[i] < 0) { const k = treeOf ? treeOf[i] : 0; if (!roots.has(k)) roots.set(k, [Pn[i * 3], Pn[i * 3 + 1], Pn[i * 3 + 2]]); }
    const NB = 24, reach = new Map(), span = new Map();
    for (let k = 0; k < m; k++) { const t = out.tree[k], y = out.P[k * 3 + 1]; const sp = span.get(t) ?? [Infinity, -Infinity]; sp[0] = Math.min(sp[0], y); sp[1] = Math.max(sp[1], y); span.set(t, sp); }
    const band = (t, y) => { const [a, b] = span.get(t); return Math.min(NB - 1, Math.max(0, Math.floor((y - a) / Math.max(b - a, 1e-6) * NB))); };
    const radial = k => { const r0 = roots.get(out.tree[k]) ?? [0, 0, 0]; const cx = out.P[k * 3] + out.axis[k * 3] * out.size[k] * 0.5 - r0[0], cz = out.P[k * 3 + 2] + out.axis[k * 3 + 2] * out.size[k] * 0.5 - r0[2]; return [cx, cz, Math.hypot(cx, cz)]; };
    for (let k = 0; k < m; k++) { const t = out.tree[k]; if (!reach.has(t)) reach.set(t, mem.alloc(Float64Array, NB, "a tree's reach")); const R = reach.get(t), b = band(t, out.P[k * 3 + 1]); R[b] = Math.max(R[b], radial(k)[2]); }
    for (const [t, R] of reach) { const S2 = mem.alloc(Float64Array, NB, "a tree's reach"); S2.set(R); for (let b = 0; b < NB; b++) R[b] = Math.max(S2[b], 0.85 * Math.max(S2[Math.max(0, b - 1)], S2[Math.min(NB - 1, b + 1)])); void t; }
    out.depth = []; out.Nc = [];
    for (let k = 0; k < m; k++) {
      const t = out.tree[k], [cx, cz, r] = radial(k), R = reach.get(t)[band(t, out.P[k * 3 + 1])], [a, b] = span.get(t);
      out.depth.push(Math.min(1, Math.max(0, 1 - r / Math.max(R, 1e-3))));
      const up = 0.25 + 0.9 * Math.max(0, (out.P[k * 3 + 1] - a) / Math.max(b - a, 1e-6) - 0.4), o = r > 1e-6 ? [cx / r, cz / r] : [0, 0];
      out.Nc.push(...norm([o[0], up, o[1]]));
    }
    let keep = null;
    if (s.budget && m > s.budget) { const f = s.budget / m; keep = []; for (let k = 0; k < m; k++) if (randf(k * 1.618 + 0.5) < f) keep.push(k); }
    // (the cards kept, eighteen numbers each, held to the node's limits before they are made)
    const kept = keep ? keep.length : m;
    plannedFits(ctx.limits, { points: kept, values: 18 * kept }, `needles (${kept} cards)`);
    const col = (a, w) => (keep ? Float32Array.from(keep.flatMap(k => a.slice(k * w, k * w + w))) : Float32Array.from(a));
    const g = Geometry.fromPositions(col(out.P, 3));
    g.points.set('axis', 'f32', 3, col(out.axis, 3)); g.points.set('N', 'f32', 3, col(out.N, 3));
    g.points.set('Nc', 'f32', 3, col(out.Nc, 3));
    for (const k of ['size', 'variant', 'h', 'path', 'order', 'depth']) g.points.set(k, 'f32', 1, col(out[k], 1));
    m = g.pointCount;
    g.detail.needles = { cards: m, style: s.style };
    return g;
  },
};

// What each piece would burn as, for fire spread and burning (Rothermel's fuel description): its size class by diameter
// (1-hour under 6 mm, 10-hour 6 to 25 mm, 100-hour 25 to 75 mm, 1000-hour above), surface-area-to-volume ratio (2 / r for
// round wood; needles by their own radius), dry mass (kg) and moisture (share of dry mass) by class.
export const FUEL_CLASSES = [
  { name: '1h', maxDiameter: 0.0064 }, { name: '10h', maxDiameter: 0.0254 }, { name: '100h', maxDiameter: 0.0762 }, { name: '1000h', maxDiameter: Infinity },
];
const fuel = {
  name: 'fuel', version: 1, category: 'grow',
  summary: "Tag wood and foliage with what they would burn as: size class (1h, 10h, 100h, 1000h by diameter), surface-area-to-volume ratio (1/m), dry mass (kg) per point's share and moisture (share of dry mass), for fire spread and burning. Wood from its radius (pscale) and the length it stands for; foliage (cards) from a needle radius and mass per card.",
  inputs: { min: 1, max: 1 },
  settings: {
    kind: { type: 'enum', values: ['wood', 'foliage'], default: 'wood' },
    density: { type: 'number', default: 450, min: 1, doc: 'Oven-dry density of the wood (kg/m^3; conifers 350 to 550).' },
    needleRadius: { type: 'number', default: 0.0006, min: 1e-6, doc: 'Foliage: needle radius (m).' },
    cardMass: { type: 'number', default: 0.03, min: 0, doc: 'Foliage: dry mass of needles per card (kg) at its full size; scaled by (size / 0.45)^2.' },
    moisture: { type: 'vec4', default: [0.08, 0.1, 0.12, 0.15], doc: 'Moisture of dead fuel per class (1h, 10h, 100h, 1000h).' },
    liveMoisture: { type: 'number', default: 1.0, min: 0, doc: 'Moisture of live foliage (1.0: 100 % of dry mass, a healthy summer crown).' },
    segment: { type: 'number', default: 0.15, min: 1e-4, doc: 'Wood: the length each point stands for (m), when there is no arc attribute.' },
  },
  reads: ['wood: pscale, arc?, dead?', 'foliage: size'], writes: ['fuelclass (f32: 0..3)', 'sav (1/m)', 'mass (kg)', 'moisture'],
  example: "g.fuel('fir_fuel', firCurves, { kind: 'wood', density: 480 })",
  cook(ctx, [src], s) {
    const n = src.pointCount, g = src.clone();
    const cls = new Float32Array(n), sav = new Float32Array(n), mass = new Float32Array(n), moist = new Float32Array(n);
    if (s.kind === 'foliage') {
      if (!src.points.has('size')) ctx.fail('missing_attribute', 'Foliage cards need size (from needles).');
      const size = src.points.data('size');
      for (let i = 0; i < n; i++) { cls[i] = 0; sav[i] = 2 / s.needleRadius; mass[i] = s.cardMass * (size[i] / 0.45) ** 2; moist[i] = s.liveMoisture; }
    } else {
      const r = src.points.has('pscale') ? src.points.data('pscale') : src.points.has('radius') ? src.points.data('radius') : null;
      if (!r) ctx.fail('missing_attribute', 'Wood needs pscale or radius (from treeskeleton).');
      const dead = src.points.has('dead') ? src.points.data('dead') : null;
      for (let i = 0; i < n; i++) {
        const d = 2 * r[i];
        let c = 0; while (c < 3 && d > FUEL_CLASSES[c].maxDiameter) c++;
        cls[i] = c; sav[i] = 2 / Math.max(r[i], 1e-5);
        mass[i] = Math.PI * r[i] * r[i] * s.segment * s.density;
        moist[i] = dead && dead[i] ? s.moisture[c] : Math.max(s.moisture[c], c === 0 ? s.liveMoisture : 0.9);   // live wood holds much more water than dead
      }
    }
    g.points.set('fuelclass', 'f32', 1, cls); g.points.set('sav', 'f32', 1, sav); g.points.set('mass', 'f32', 1, mass); g.points.set('moisture', 'f32', 1, moist);
    let total = 0; const byClass = [0, 0, 0, 0]; for (let i = 0; i < n; i++) { total += mass[i]; byClass[cls[i]] += mass[i]; }
    g.detail.fuel = { mass: +total.toFixed(3), byClass: byClass.map(v => +v.toFixed(3)) };
    return g;
  },
};

export default [conifer, needles, fuel];
