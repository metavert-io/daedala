// settle: set things on a substrate without their passing through each other (src/solvers/settle.js). Corals, sponges,
// clams and fans on a reef, boulders on a slope, props on a floor: each candidate an instance of a template, its volume the
// spheres fitted to the template, its foot set on the ground (neither floating nor buried past its base, tilted to a slope
// if it must), its spheres kept clear of everything settled before it (made smaller, moved a little, or left out).
import { Geometry } from '../geo/geometry.js';
import { fail } from '../errors.js';
import { sampler as fieldSampler } from './code.js';
import { fitShape, settle as settleThings, rotate, fromTo, axisAngle, qmul } from '../solvers/settle.js';
import * as SH from './shapes.js';
import { workCounter } from '../geo/limits.js';

const settle = {
  name: 'settle', version: 1, category: 'place',
  summary: "Set things on a substrate without their passing through each other: every candidate point an instance of a template (scaled, oriented), its volume the spheres fitted to the template's points, its foot set on a height field (neither floating nor buried past its base; tilted toward a slope if it must). Settled most important and biggest first; one that would overlap what is already there is made smaller (as a colony stops where its neighbour grows), then moved a little, then left out. Fixed points go first and never move. Reports what it kept, shrank, moved and left out, and checks the result: overlapping pairs, floating and buried feet.",
  inputs: { min: 2, max: 64, doc: 'The candidates (points: P, and optionally orient (f32x4 quaternion) or N and yaw, scale, tpl (i32: which template), priority, clearance (m), fixed (i32), minScale, onGround (i32)); then a height field to stand on (optional: any input with a height layer); then the templates (meshes or point clouds), in order: tpl 0 is the first.' },
  settings: {
    tol: { type: 'number', default: 0.01, min: 0, doc: 'Overlap allowed between two things\' spheres (m).' },
    float: { type: 'number', default: 0.03, min: 0, doc: 'How far a point of a foot may stand above the ground (m).' },
    bury: { type: 'number', default: 0.15, min: 0, doc: 'How deep a point of a foot may sink below the ground, a share of the thing\'s height.' },
    embed: { type: 'number', default: 0.03, min: 0, doc: 'How far a thing is set into the ground (a share of its height), where it has room.' },
    maxTilt: { type: 'number', default: 35, min: 0, max: 90, doc: 'Degrees a thing may be tilted toward a slope under its foot.' },
    shrink: { type: 'number', default: 0.88, min: 0.1, max: 0.99, doc: 'Each step down in size when it does not fit.' },
    minScale: { type: 'number', default: 0.55, min: 0.01, max: 1, doc: 'The least size it may be made, a share of its own (points may set their own).' },
    jitter: { type: 'int', default: 6, min: 0, max: 64, doc: 'Tries at moving it a little when no size fits where it is.' },
    reach: { type: 'number', default: 0.35, min: 0, doc: 'How far those tries go, a share of its radius.' },
    cells: { type: 'int', default: 4, min: 1, max: 16, doc: 'Cells across a template for fitting its spheres (more: tighter, slower).' },
    countBy: { type: 'string', default: '', doc: 'An integer point attribute (a kind): the kept counted by its values in detail.settle.counts.' },
    countNames: { type: 'array', check: SH.shaped(SH.listOf(SH.str(128), 4096)), default: [], doc: 'Names for countBy\'s values (0, 1, ...): counts keyed by name.' },
    seed: { type: 'int', default: 1 },
  },
  reads: ['P', 'orient | N + yaw', 'scale', 'tpl', 'priority', 'clearance', 'fixed', 'minScale', 'onGround'], writes: ['P', 'orient', 'scale', 'shrunk', 'moved', 'tilted', 'detail.settle'],
  example: "g.settle('placed', [candidates, ground, coral, sponge], { tol: 0.01, maxTilt: 30 })",
  pitfalls: ['Templates should stand on their own origin with their up along +y: the foot is their lowest points.', 'A template much bigger than the others makes the spatial hash coarse: split it, or give it its own pass.'],
  cook(ctx, [cands, ...rest], s) {
    const ground = rest.find(g => [...g.fields.values()].some(f => f.kind === 'height' && f.layers.has('height')));
    const templates = rest.filter(g => g !== ground);
    if (!templates.length) ctx.fail('missing_input', 'settle needs at least one template after the candidates (and the ground, if any).');
    const n = cands.pointCount, P = cands.P, has = a => cands.points.has(a), get = a => cands.points.data(a);
    const shapes = templates.map(t => { if (!t.pointCount) ctx.fail('setting_range', 'A template has no points.'); return fitShape(t.P, { cells: s.cells }); });
    let gfun = null;
    if (ground) { const hf = [...ground.fields.values()].find(f => f.kind === 'height' && f.layers.has('height')), at = fieldSampler(hf, { fail: () => null }), H = hf.layer('height'), [ox, , oz] = hf.origin; gfun = (x, z) => { const xx = Math.min(Math.max(x, ox), ox + hf.dims[0] * hf.dx), zz = Math.min(Math.max(z, oz), oz + hf.dims[1] * hf.dx); return at(xx, zz)(H); }; }
    const orient = has('orient') ? get('orient') : null, N = has('N') ? get('N') : null, yaw = has('yaw') ? get('yaw') : null;
    const num = (a, i, d) => (has(a) ? get(a)[i] : d);
    const things = [];
    for (let i = 0; i < n; i++) {
      let q = [0, 0, 0, 1];
      if (orient) q = [orient[i * 4], orient[i * 4 + 1], orient[i * 4 + 2], orient[i * 4 + 3]];
      else { if (N) q = fromTo([0, 1, 0], [N[i * 3], N[i * 3 + 1], N[i * 3 + 2]].map((v, _, a) => v / (Math.hypot(...a) || 1))); if (yaw) q = qmul(q, axisAngle([0, 1, 0], yaw[i])); }
      const tpl = Math.round(num('tpl', i, 0));
      if (tpl < 0 || tpl >= shapes.length) ctx.fail('setting_range', `Point ${i} names template ${tpl}; there are ${shapes.length}.`);
      things.push({ p: [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]], q, s: num('scale', i, 1), shape: tpl, priority: num('priority', i, 0), clearance: num('clearance', i, 0), fixed: num('fixed', i, 0) > 0.5, minScale: num('minScale', i, s.minScale), onGround: ground ? num('onGround', i, 1) > 0.5 : false });
    }
    // (its tries and its looks among what is already settled, counted as they go: WORK_LIMITS.settle)
    const work = workCounter(ctx.limits, 'settle', { where: 'settle', product: `tries and looks among the settled (${n} candidates)`, ask: 'Fewer candidates, fewer jitter tries, a larger minScale (points\' own too: one of 0 shrinks without end) or a smaller shrink' });
    const { report } = settleThings(things, shapes, { ground: gfun, tol: s.tol, float: s.float, bury: s.bury, embed: s.embed, maxTilt: s.maxTilt * Math.PI / 180, shrink: s.shrink, jitter: s.jitter, reach: s.reach, seed: s.seed, work });
    const keep = []; things.forEach((t, i) => { if (t.kept) keep.push(i); });
    const out = new Geometry();
    out.setTopology(Uint32Array.from([0]), new Uint32Array(0), new Uint8Array(0));
    out.points = cands.points.select(keep);
    out.points.set('P', 'f32', 3, Float32Array.from(keep.flatMap(i => things[i].p)));
    out.points.set('orient', 'f32', 4, Float32Array.from(keep.flatMap(i => things[i].q)));
    out.points.set('scale', 'f32', 1, Float32Array.from(keep.map(i => things[i].s)));
    out.points.set('shrunk', 'f32', 1, Float32Array.from(keep.map(i => things[i].shrunk)));
    out.points.set('moved', 'i32', 1, Int32Array.from(keep.map(i => (things[i].moved ? 1 : 0))));
    out.points.set('tilted', 'i32', 1, Int32Array.from(keep.map(i => (things[i].tilted ? 1 : 0))));
    out.detail = structuredClone(cands.detail);
    // (the worst pairs, by the kept points' indices)
    out.detail.settle = { ...report, pairs: undefined, worstPairs: report.pairs.slice(0, 12).map(([a, b, d]) => ({ a, b, depth: +d.toFixed(4) })), templates: shapes.map(sh => ({ spheres: sh.spheres.length, height: +sh.height.toFixed(3), radius: +sh.radius.toFixed(3) })) };
    delete out.detail.settle.pairs;
    if (s.countBy && has(s.countBy)) { const v = get(s.countBy), c = {}; for (const i of keep) { const k = s.countNames[Math.round(v[i])] ?? Math.round(v[i]); c[k] = (c[k] ?? 0) + 1; } out.detail.settle.counts = c; }
    return out;
  },
};

export default [settle];
