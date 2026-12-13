// Whitewater from the liquid: spray, foam and bubbles (Ihmsen, Akinci, Akinci and Teschner 2012, "Unified spray, foam and
// air bubbles for particle-based fluids", on the grid). Each step a sample of the liquid's particles is tried, and makes
// whitewater by how much air it would trap (the flow's curl: where it churns and folds over), how sharply it leaves the
// surface (a crest: near the surface and moving out of it, fast), both weighted by how fast it goes. They live in a pool of
// GPU particles (daedala/solvers/particles) and are carried by the liquid, by what is round them:
//   spray (kind 0), in the air: falls, with a little air drag;
//   foam (kind 1), on the surface: drifts with the water, held at the surface, fading;
//   bubbles (kind 2), in the water: rise and are carried, and turn to foam at the surface.
// A particle's kind is decided again each step from the liquid's density where it is.
//
// createWhitewater(renderer, liquid, { count (pool), tries (per step), trappedAir, crest (particles a second per unit of each
// potential, per liquid particle), speed: [from, to] (m/s: the kinetic weighting), life: [min, max] (s), sprayDrag, foamDrag,
// bubbleDrag, buoyancy (m/s^2), ground (as particles' ground), wind (TSL (p, t) -> vec3, the air for spray) })
// -> { pool (the particles), step(dt), U }
import { If, float, int, vec3, vec4, select, clamp, smoothstep, length, normalize, dot, uniform, max, min } from 'three/tsl';
import { createParticles } from './particles.js';

export function createWhitewater(renderer, liquid, o = {}) {
  // (the box from the liquid's origin uniform, so whitewater follows a region that is moved with relocate)
  const { dx, NX, NY, NZ, origin } = liquid, org = liquid.U?.origin ?? vec3(...origin), ext = vec3(NX * dx, NY * dx, NZ * dx), top = org.add(ext);
  const inBox = p => p.x.greaterThan(org.x).and(p.x.lessThan(top.x)).and(p.y.greaterThan(org.y)).and(p.y.lessThan(top.y)).and(p.z.greaterThan(org.z)).and(p.z.lessThan(top.z));
  const den = p => select(inBox(p), liquid.densityNode(p), float(0));
  const flow = p => select(inBox(p), liquid.velocityNode(p), vec3(0));
  const g = 9.81, air = o.wind ?? (() => vec3(0));
  // (bubbles a few millimetres across rise about 0.3 m/s through still water: buoyancy over drag)
  const C = { sprayDrag: o.sprayDrag ?? 0.4, foamDrag: o.foamDrag ?? 6, bubbleDrag: o.bubbleDrag ?? 10, buoyancy: o.buoyancy ?? 3 };
  // kind from the water round it: spray in the air, foam at the surface, bubbles under it
  const kindNode = p => { const d = den(p); return select(d.lessThan(0.15), float(0), select(d.lessThan(0.7), float(1), float(2))); };
  // forces: (extra acceleration, drag toward the "wind", which is the water's velocity under water and the air's in it)
  const forceNode = (p, v, kind) => {
    const d = den(p);
    // foam: weightless, nudged along the vertical toward where the density is half (the surface)
    const foamA = vec3(0, g, 0).add(vec3(0, clamp(d.sub(0.5).mul(8), -2, 2), 0));
    const bubbleA = vec3(0, g + C.buoyancy, 0);
    const a = select(kind.lessThan(0.5), vec3(0), select(kind.lessThan(1.5), foamA, bubbleA));
    const drag = select(kind.lessThan(0.5), float(C.sprayDrag), select(kind.lessThan(1.5), float(C.foamDrag), float(C.bubbleDrag)));
    return vec4(a, drag);
  };
  // the liquid's walls hold whitewater in as they hold the water (its open sides and its top let it go), and its obstacles
  // keep it out
  const collideNode = (p, v) => {
    const m = dx * 0.1;
    ['x', 'y', 'z'].forEach(a => {
      if (liquid.sides[`${a}0`] === 'wall') If(p[a].lessThan(org[a].add(m)), () => { p[a].assign(org[a].add(m)); v[a].assign(max(v[a], 0)); });
      if (liquid.sides[`${a}1`] === 'wall') If(p[a].greaterThan(top[a].sub(m)), () => { p[a].assign(top[a].sub(m)); v[a].assign(min(v[a], 0)); });
    });
    if (liquid.sdf) { const sd = liquid.sdf.tsl.distance(p); If(sd.lessThan(m), () => { const n = liquid.sdf.tsl.normal(p); p.addAssign(n.mul(float(m).sub(sd))); v.subAssign(n.mul(min(dot(v, n), 0))); }); }
  };
  // spray drags toward the air, the rest toward the water
  const pool = createParticles(renderer, {
    count: o.count ?? 65536, gravity: g, onGround: 'die',
    // spray that falls below the region's floor (or the ground given) is gone
    ...(o.ground ? { ground: o.ground } : { groundNode: () => org.y }),
    windNode: (p, t) => select(den(p).lessThan(0.15), air(p, t), flow(p)), forceNode, kindNode, collideNode,
  });
  // generation: try a liquid particle at random; its potentials decide whether it makes whitewater here
  const NP = liquid.NP, pos = liquid.buffers.pos, vel = liquid.buffers.vel;
  const tries = o.tries ?? 8192, U = { dt: uniform(1 / 60) };
  const S = { trappedAir: o.trappedAir ?? 6, crest: o.crest ?? 10, v0: o.speed?.[0] ?? 2.5, v1: o.speed?.[1] ?? 6 };
  const run = pool.emitter((k, rand) => {
    const i = int(rand(2).mul(NP)).min(NP - 1), P = pos.element(i), V = vel.element(i);
    const p = P.xyz, v = V.xyz, sp = length(v);
    const e = dx * 0.75;
    // the flow's curl (trapped air: where it churns), from the grid's velocity a cell either side
    const ux = flow(p.add(vec3(e, 0, 0))).sub(flow(p.sub(vec3(e, 0, 0)))), uy = flow(p.add(vec3(0, e, 0))).sub(flow(p.sub(vec3(0, e, 0)))), uz = flow(p.add(vec3(0, 0, e))).sub(flow(p.sub(vec3(0, 0, e))));
    const curl = length(vec3(uy.z.sub(uz.y), uz.x.sub(ux.z), ux.y.sub(uy.x))).div(2 * e);
    // the surface: where the density falls off, its outward normal down the density's slope
    const gx = den(p.add(vec3(e, 0, 0))).sub(den(p.sub(vec3(e, 0, 0)))), gy = den(p.add(vec3(0, e, 0))).sub(den(p.sub(vec3(0, e, 0)))), gz = den(p.add(vec3(0, 0, e))).sub(den(p.sub(vec3(0, 0, e))));
    const grad = vec3(gx, gy, gz), n = normalize(grad.negate().add(vec3(0, 1e-6, 0))), near = smoothstep(0.05, 0.25, length(grad));
    const crest = near.mul(smoothstep(0.5, 0.9, dot(normalize(v.add(vec3(0, 1e-6, 0))), n)));
    const trap = smoothstep(2, 12, curl);
    const kin = smoothstep(S.v0, S.v1, sp);
    // particles a second per liquid particle, times the share of them each try stands for
    const rate = trap.mul(S.trappedAir).add(crest.mul(S.crest)).mul(kin).mul(P.w);
    const jit = vec3(rand(3), rand(4), rand(5)).sub(0.5).mul(dx * 0.5);
    return { chance: clamp(rate.mul(U.dt).mul(NP / tries), 0, 1), at: p.add(jit), velocity: v.add(vec3(rand(6), rand(7), rand(8)).sub(0.5).mul(sp.mul(0.25))) };
  }, { tries, life: o.life ?? [1, 4], kind: 1 });
  return {
    pool, U, run,
    // once a frame, after liquid.step: make whitewater from the liquid as it is, and move it all
    step(dt) { U.dt.value = dt; run(); pool.step(dt); },
  };
}
