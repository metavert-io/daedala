// The settings the rigid and machine ops share for their Rapier worlds' options (solvers/rigid-motion.js): each left out
// unless a scene gives it (a node that gives none has the cache key it had), or its project's edition gives it. Edition 3
// (chosen 2026-12-20 from measurements, below): scale 100, air and checks on. The prediction distance stays Rapier's own
// (0.02 of the length unit, the same in metres at any scale): 0.5 mm for every world made a block dropped at 6.3 m/s at
// 240 steps a second land by sinking 23 mm in a step rather than on a speculative contact (0.07 mm at Rapier's own) (its glue broke in 4 places
// instead of 6), and a block set 0.5 mm over a slope, its contact found at exactly that distance and kept by Rapier while
// it fell 2.7 mm into the slope, slid 4.7 % fast; the machine's own (1 mm) is already inside the range measured for it.
import * as SH from './shapes.js';
// (an edition-3 default, src/project/edition.js)
const ed3 = v => ({ editions: { 3: v } });

const PASS = SH.either(SH.bool, SH.obj({ maxSpeed: SH.num(0, 100), deepDepth: SH.num(0, 0.1), slop: SH.num(0, 0.01), trustDepth: SH.num(0, 0.1), iterations: SH.int(1, 64), beta: SH.num(0, 1), shock: SH.either(SH.bool, SH.num(0, 1)), groundMargin: SH.num(0, 0.1), stopInto: SH.bool }));
const AIR = SH.either(SH.bool, SH.obj({ rho: SH.num(0, 2000), cd: SH.num(0, 10) }));
const CHECKS = SH.either(SH.bool, SH.obj({ energy: SH.num(0, 1), momentum: SH.num(0, 1), mass: SH.num(0, 1), every: SH.int(1, 1e6) }));

export const RIGID_OPTION_SETTINGS = Object.freeze({
  scale: { type: 'number', min: 0.01, max: 1e4, ...ed3(100), doc: "Rapier's units a metre (1 when left out; edition 3: 100). Its contacts between hulls under about 0.02 of its units across go wrong (a 1 cm cube on a 2 cm hull block fell through it in 7 of 20 placements at 1 unit a metre, none at 3 or more): centimetre pieces want 100. Positions, speeds and masses read the same at any scale." },
  predictionDistance: { type: 'number', min: 0, max: 1, doc: "Metres: how far apart two shapes may be and still get a contact (Rapier's own when left out: 0.02 of the typical size, 1 mm in a machine; 0.5 mm suits small parts in narrow gaps, where a thin tile face first held at a thin wall at 240 to 960 steps a second from 0.3 mm up and a 2.55 mm cube fell freely into a 4.85 mm bore up to 1 mm). Too far, and something narrow between two walls is held off both of them by contacts it never reaches (a 2.55 mm cube hovered over a 4.85 mm bore at 20 mm); too near, and a fast thin piece can pass through a thin wall in one step, and a fast body at a coarse step lands by sinking in rather than on a contact found ahead of it (a 1 m block at 6.3 m/s at 240 steps a second sank 23 mm in a step at 0.5 mm, 0.07 mm at Rapier's own 21 mm)." },
  positionPass: { type: 'any', check: SH.shaped(PASS), doc: "true (or { maxSpeed, deepDepth, slop, trustDepth, iterations, beta, shock, groundMargin, stopInto }): after each step every body that lies in another, or in a closed convex part of the static colliders, is moved back out of it, positions only, but for the speed into what it is pushed out of with stopInto (solvers/position-pass.js: Gauss-Seidel position correction with shock propagation, Guendelman et al. 2003). A corner deeper than deepDepth (0.5 mm) comes back to it at once; the rest at no more than maxSpeed (0.2 m/s). A body moved out of something fixed loses its speed into it (stopInto: true) and a body within groundMargin (1 mm) over something fixed stands on it, so what is above it moves (both chosen: without them a pane's shards, one pressed into the floor by a neighbour crossing it edge to edge, sank 30 mm). Numerical, not physics: what Rapier's soft contacts leave in (a light piece pressed into the ground by a heavy one) comes out. detail's options.positionPass says what it did." },
  fresh: { type: 'bool', doc: "true: every pair's contacts are found again once they move 1e-3 of Rapier's units, instead of kept while they move under 5 % of the typical size (a long piece spinning past another slides through it on contacts a step old). Costs time." },
  keepMotion: { type: 'bool', doc: "true: each body's motion over a step, where its velocity says it, is summed in double precision and the body put there, so single precision's rounding does not add up (a slow body far from the world's origin stops moving otherwise). A numerical fix that only puts back what the velocity moved." },
  air: { type: 'any', ...ed3(true), check: SH.shaped(AIR), doc: "Edition 3: true. true (or { rho, cd }): every body in flight is slowed by air, 1/2 rho cd A v^2 against its motion, A the shadow its hull casts along it (solvers/air-drag.js): rho 1.204 kg/m^3, cd 0.47 for a ball and 1.05 for any other body (Hoerner 1965), or the cd given for all." },
  checks: { type: 'any', ...ed3(true), check: SH.shaped(CHECKS), doc: "Edition 3: true. true (or { energy, momentum, mass, every }): the run checks itself (solvers/bake-checks.js): its steps never make energy (within 1 % of the most it had), momentum is conserved within each group of bodies that touch only each other (1e-3), every body's mass and inertia are ones it can have and its shape and density give (1 %), and no frame loses over 0.1 mm of a body's motion to rounding. Reported in detail's options.checks, and checked with the scene's checks: a run that fails them fails `daedala test`." },
});

// The options a node's settings give, for createRigidWorld / createMachine: only those it gives
export function rigidOptions(s) {
  const out = {};
  for (const k of ['scale', 'predictionDistance', 'positionPass', 'fresh', 'keepMotion', 'air', 'checks']) if (s[k] !== undefined && s[k] !== false) out[k] = s[k];
  return out;
}

// The checks as one of the scene's checks (an op's reports, graph/cook.js): none unless the node asked for them
export function checksReport(C) {
  if (!C) return [];
  const why = [];
  if (!C.energy.ok) why.push(`its steps made ${C.energy.maxExcessJ} J (${(C.energy.maxExcessShare * 100).toPrecision(3)} % of the most it had)`);
  if (!C.momentum.ok) why.push(`momentum out by ${C.momentum.worstRel} in ${C.momentum.over} step(s)`);
  if (!C.mass.ok) why.push(`${C.mass.badCount} bod${C.mass.badCount === 1 ? 'y' : 'ies'} with a mass or inertia it cannot have (${C.mass.bad.slice(0, 3).map(b => `${b.body}: ${b.why}`).join('; ')})`);
  if (C.motion && !C.motion.ok) why.push(`${C.motion.over} frame(s) lost over ${C.motion.tolMm} mm of a body's motion to rounding (worst ${C.motion.worstMm} mm)`);
  return [{ ok: !!C.ok, checks: [{ expect: `the run checks itself: energy, momentum, masses, motion (options.checks)${why.length ? `: ${why.join('; ')}` : ''}`, ok: !!C.ok }], values: { energy: C.energy.maxExcessShare, momentum: C.momentum.worstRel, mass: C.mass.badCount, motion: C.motion?.worstMm ?? 0 } }];
}
