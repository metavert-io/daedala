// What any one node's geometry may hold, and the guards that keep generators and solvers from looping without end
// (plain JavaScript, browser-safe). The per-input limits (PNG_LIMITS, MAKEHUMAN_LIMITS, CAMPFIRE_LIMITS...) check what a
// file or a setting claims; these are the backstop for whatever one of them misses:
//
//   - cook() checks every op's output against GEO_LIMITS (points, prims, vertices, attribute values), or against the
//     cook's own `limits` (tighter or looser, for every node), raised only by what the op's own settings explicitly ask
//     for (op.limits(settings), e.g. scatter's count);
//   - the builders that grow geometry in plain arrays (the twig op's Shape, the desert plants' PlantMesh) check
//     GEO_LIMITS.builder as each point is added, so a runaway generator stops long before memory does;
//   - loopGuard(what, max) is a counter for the step and iteration loops of the solvers and generators: past `max`
//     iterations it throws, naming the loop.
//
// All of them throw a DaedalaError with the code 'over_limit'.
import { DaedalaError } from '../errors.js';

export const GEO_LIMITS = Object.freeze({
  points: 1 << 24,       // per node's output
  prims: 1 << 24,
  vertices: 1 << 26,
  values: 1 << 28,       // attribute values in all (points, vertices and prims, every component)
  builder: 1 << 22,      // points a builder holds in plain arrays (about 8 bytes a number: some 1.5 GB at the limit)
  iterations: 1 << 28,   // a guarded loop's default
});

export function overLimit(what, hint = 'Lower the setting that asks for this much, or split the work.') {
  throw new DaedalaError('over_limit', what, { hint });
}

/** A counter for a loop: call it once an iteration; past `max` it throws, naming the loop. */
export function loopGuard(what, max = GEO_LIMITS.iterations) {
  let n = 0;
  return () => { if (++n > max) overLimit(`${what}: more than ${max} iterations`, 'A setting or an input asks for far more work than it should; check the values that drive this loop.'); };
}

/** The limits for one node: `base` (GEO_LIMITS, or a cook's own), raised (never lowered) by an op's explicit asks. */
export function limitsFor(base, ...raises) {
  const out = { ...GEO_LIMITS };
  for (const k of ['points', 'prims', 'vertices', 'values']) { const v = base?.[k]; if (typeof v === 'number' && v >= 0) out[k] = v; }
  for (const r of raises) for (const k of ['points', 'prims', 'vertices', 'values']) {
    const v = r?.[k];
    if (typeof v === 'number' && Number.isFinite(v) && v > out[k]) out[k] = v;
  }
  // (more points asked for by the op: room for their attributes too, up to 32 components each)
  if (raises.some(r => r?.points > (base?.points ?? GEO_LIMITS.points))) out.values = Math.max(out.values, out.points * 32);
  if (raises.some(r => r?.prims > (base?.prims ?? GEO_LIMITS.prims))) out.vertices = Math.max(out.vertices, out.prims * 4);
  return out;
}

/** Throws over_limit unless g (a Geometry) is within `limits`: points, prims, vertices and attribute values. */
export function checkGeometry(g, limits = GEO_LIMITS, where = 'the output') {
  const L = limits;
  if (g.pointCount > L.points) overLimit(`${where} has ${g.pointCount} points, more than the ${L.points} a node may have (GEO_LIMITS.points)`);
  if (g.primCount > L.prims) overLimit(`${where} has ${g.primCount} prims, more than the ${L.prims} a node may have (GEO_LIMITS.prims)`);
  if (g.vertCount > L.vertices) overLimit(`${where} has ${g.vertCount} vertices, more than the ${L.vertices} a node may have (GEO_LIMITS.vertices)`);
  let values = 0;
  // (a simulation's recorded frames are its solver's to bound: they are not counted here)
  for (const t of [g.points, g.verts, g.prims]) for (const a of t.map.values()) values += a.data.length;
  if (values > L.values) overLimit(`${where} holds ${values} attribute values, more than the ${L.values} a node may have (GEO_LIMITS.values)`);
}
