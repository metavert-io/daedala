// creature: a swimming body from a few numbers (src/solvers/creature.js): fish, sharks, rays, turtles, jellyfish, with where
// each point lies on the body, for the swim node to move it.
import { Geometry } from '../geo/geometry.js';
import { fail } from '../errors.js';
import { PRESETS, buildCreature, swimOffset } from '../solvers/creature-shapes.js';
import * as SH from './shapes.js';

const creature = {
  name: 'creature', version: 1, category: 'make',
  summary: "A swimming body from a preset or a few numbers: a fish lofted along its spine (depth, width, where it is deepest, its tail's stalk, a forked, lunate, round or truncate tail, dorsal, pectoral and anal fins, a hump), a shark (a heterocercal tail), a ray (a manta's wings and horns), a turtle (a shell, a head, four flippers), a jellyfish (a bell and its arms), an eel (a moray: a fin all round), a comb jelly (eight comb rows), a sea star (a Linckia's arms, a cushion star). A fish has a deeper head where asked, a rounded snout, an upturned mouth with lips, eyeballs in sockets and a gill cover (detail 1 and 2), its fins grids of rays from root to margin. Points carry spine (0 nose to 1 tail), side (-1 to 1 across), edge (on a fin, 0 at its root to 1 on its free outline: for coloured margins), ray (on a fin, which of its rays, 0 at its leading end), girth (on a fish's body, the distance round from the back's midline: for scales), gill (how far behind the gill cover's edge or a shark's first slit; 9 away from them), around (on a fish's body, 0 on the back's midline to 1 on the belly's: for patterns that follow its outline), fin (0 body, 1 dorsal, 2 pectoral, 3 tail, 4 anal, 5 front flippers, 6 back flippers, 7 arms, 8 comb rows, 9 eyes, 10 a sea star's arms) and pivot (a flipper's root; an eye's centre); pages move them with daedala/solvers/creature's swimNode.",
  inputs: { min: 0, max: 0 },
  settings: {
    preset: { type: 'enum', values: Object.keys(PRESETS), default: 'jack' },
    length: { type: 'number', default: 1, min: 0.001, doc: 'Nose to tail (m); a ray: nose to the end of its body; a jellyfish: across its bell.' },
    shape: { type: 'object', check: SH.shaped(SH.plain({ lo: -1000, hi: 1000, max: 256 })), default: {}, doc: 'Overrides of the preset: depth, width, peak, peduncle, tail, tailSpan, dorsal [start, end, height], dorsal2, pectoral, anal, nose, hump; span, thickness, horns (rays); flipper (turtles); arms, armLength (jellyfish).' },
    phase: { type: 'number', default: -1, doc: 'Pose it mid-stroke at this phase (radians) with the swim mode; -1: at rest.' },
    detail: { type: 'int', default: 0, min: 0, max: 2, doc: "A fish's make: 0 a school's (cheap: 28 rings of 14 sides, each fin one strip, eyes left to the shader), 1 near (56 x 32, fins as grids of rays, eyeballs in sockets, a mouth with lips, a gill cover), 2 a hero's (84 x 44, finer fins and eyes)." },
  },
  reads: [], writes: ['P, spine, side, fin, pivot, edge, ray, girth, gill, around', 'detail.creature (eye: centre and radius, gill, rays per fin)'],
  example: "g.creature('shark', { preset: 'grey-reef-shark', length: 1.8 })",
  cook(ctx, _, s) {
    for (const k of Object.keys(s.shape)) if (!['kind', 'depth', 'width', 'peak', 'peduncle', 'tail', 'tailSpan', 'dorsal', 'dorsal2', 'pectoral', 'anal', 'nose', 'hump', 'lips', 'span', 'thickness', 'wingPeak', 'horns', 'snout', 'flipper', 'beak', 'height', 'arms', 'armLength', 'mode', 'jaw', 'fin', 'rows', 'disc', 'armWidth', 'tipWidth', 'cushion', 'head', 'belly', 'blunt', 'mouth', 'eye', 'gill', 'gills', 'rays', 'roundFins'].includes(k)) fail('setting_type', `creature has no shape setting '${k}'.`);
    const c = buildCreature({ preset: s.preset, ...s.shape, detail: s.detail }), n = c.P.length / 3, P = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      let o = [0, 0, 0];
      if (s.phase >= 0) o = swimOffset({ spine: c.spine[i], side: c.side[i], fin: c.fin[i], pivot: [c.pivot[i * 3], c.pivot[i * 3 + 1], c.pivot[i * 3 + 2]], position: [c.P[i * 3], c.P[i * 3 + 1], c.P[i * 3 + 2]], edge: c.edge[i], ray: c.ray?.[i] ?? 0 }, { phase: s.phase, mode: c.mode });
      for (let k = 0; k < 3; k++) P[i * 3 + k] = (c.P[i * 3 + k] + o[k]) * s.length;
    }
    const g = Geometry.fromPositions(P), polys = [];
    for (let t = 0; t < c.index.length; t += 3) polys.push([c.index[t], c.index[t + 1], c.index[t + 2]]);
    g.setPolys(polys, true);
    for (const a of ['spine', 'side', 'fin', 'edge', 'ray', 'girth', 'gill', 'around']) if (c[a]) g.points.set(a, 'f32', 1, c[a]);
    g.points.set('pivot', 'f32', 3, Float32Array.from(c.pivot, v => v * s.length));
    let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], P[i * 3 + k]); mx[k] = Math.max(mx[k], P[i * 3 + k]); }
    g.detail.creature = { preset: s.preset, kind: c.kind, mode: c.mode, length: mx[0] - mn[0], height: mx[1] - mn[1], width: mx[2] - mn[2], fins: [...new Set(Array.from(c.fin))].sort(), ...(c.eye ? { eye: c.eye.map(v => v * s.length), gill: c.gillAt, rays: c.rays } : {}) };
    return g;
  },
};

export default [creature];
