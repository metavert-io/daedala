// Wear for hard surfaces in a page (three.js TSL; browser-safe: import from 'daedala/nodes/wear'): layered onto any
// MeshStandardNodeMaterial (or MeshPhysicalNodeMaterial) in its own shader, so no extra render pass, no textures and no
// attributes: paint chipped through to primer and bare metal on convex edges, grime in concave corners, dust settled on
// faces that look up, smudges and fingerprints on polished metal, and roughness broken up everywhere. Deterministic: every
// mask is seeded noise of the position (world space by default: merged static geometry keeps its look), so the same seed
// gives the same wear on every frame, every run and every machine.
//
// ---- where the edges are: curvature from the screen derivatives
// A rounded edge (a bevel's strip, a lathe's fillet) is where the interpolated normal turns quickly along the surface. Over
// a pixel the normal N changes by dN/dx, dN/dy while the point moves by dP/dx, dP/dy; along a step dP the normal's change
// dN = k dP on a surface curving at k (1/m) in that direction (positive convex, negative concave: Rodrigues' formula), so
//   k = (dN/dx . dP/dx + dN/dy . dP/dy) / (|dP/dx|^2 + |dP/dy|^2)
// is the mean of the normal curvature along the two screen steps, weighted by how far they reach: 1/r across a fillet of
// radius r seen square on, half that seen along it, zero on a flat face. It needs no attribute, so merging meshes (which
// keeps only position, normal and uv) loses nothing, and it is metric: the same edge reads the same from any distance.
// edgeRadius sets what counts as an edge: curvature from 0.5 / edgeRadius (none) to 1.5 / edgeRadius (all). Where a pixel
// is wider than the edge (far off) the mask fades out, so a sub-pixel bevel does not sparkle. A flat-shaded hard edge has
// no curvature: bevel the edges you want worn (daedala's bevel op, or any rounded profile), or give your own `edge` mask.
//   do Carmo, "Differential Geometry of Curves and Surfaces", 1976, sec. 3-2 (Rodrigues); the screen-derivative form is
//   the usual real-time curvature estimate (e.g. Mikkelsen 2020, as in daedala/nodes/surface).
//
// ---- the layers (all amounts 0..1 and chosen for looks; none is a measurement)
//   edge:   paint worn off convex edges (kind 'paint': through a primer coat to bare metal at the chips' middles; 'metal':
//           edges burnished brighter and smoother; 'anodised': the dyed layer worn to bare aluminium; 'rubber': scuffed
//           lighter). The chips' outline is noise at two scales (about 2 cm and 3 mm), so an edge wears in chips and runs,
//           not as a line, and a few chips lie out on the faces (knocks).
//   grime:  dark, rough dirt in concave curvature (fillets, weld roots, inside corners) and in your own `cavity` mask (an
//           occlusion attribute, a height near a floor).
//   dust:   a pale matt layer on faces whose normal looks up (from 35 to 70 degrees off vertical it thins out), patchy.
//   smudge: blotches of raised roughness and fingerprints (ridges about 0.5 mm apart: epidermal ridges are 0.4-0.5 mm
//           wide, Cummins and Midlo, "Finger Prints, Palms and Soles", 1943) on polished metal, faded where finer than a pixel.
//   breakup: the roughness multiplied by low and high noise, so no surface is one even sheen.
//   scuff:  where hands and the things they carry rub (give `hands`: a band of world heights): the finish darker and
//           smoother in blotches about 8 cm across (skin oil, rubbed sheen), short scratches a little off the horizontal
//           (about 0.5 mm wide and 4 cm long, drawn only close up) through the paint to the primer, and more knocks.
//   base:   grime and dust kicked up from the floor (give `floor`: its world height): thickest at the floor, thinning out
//           by `reach` with a ragged top (noise at about 30 cm along the floor), and more knocks (boots, trolleys).
//
// wear(material, options) -> material: sets its colorNode, roughnessNode, metalnessNode (and normalNode when relief > 0)
//   from what it had (its nodes, else its color / roughness / metalness), and returns it. Options:
//   kind: 'paint' (default) | 'metal' | 'chrome' | 'anodised' | 'rubber';
//   amount: { edge, grime, dust, smudge, breakup, scuff, base } (defaults by kind; 0 turns a layer off; scuff and base
//     draw only where `hands` and `floor` are given);
//   seed (number, default 0), scale (noise size multiplier, default 1: bigger is coarser);
//   edgeRadius (m, default 0.012), edge (a float node 0..1 added to the curvature's mask), cavity (likewise for grime);
//   hands: [lo, hi] (world heights, m: e.g. [0.8, 1.5] for a standing person's hands), floor: the floor's world height
//     (m) or { y, reach } (reach: how high the grime rises, m, default 0.3); heights are the world's in either space;
//   space: 'world' (default: the wear stays put in the world, for static and merged meshes) | 'object' (moves with the mesh:
//     moving parts); dust always settles by the world's up;
//   primer: [r, g, b] (linear; default a red-oxide primer), metal: [r, g, b] (bare steel), dustColor, grimeColor;
//   relief: paint thickness for the chips' edges (m, default 0: none; 0.0001 is a heavy industrial coat), drawn with
//     daedala/nodes/surface's surfaceBump onto the material's own normalNode if it has one.
// wearMasks(options) -> { curvature, edge, chip, bare, cavity, dust, smudge, breakup, scuff, scratch, base } (float nodes,
//   0..1 but curvature):
//   the same masks, to build your own layering or to draw them (debugging, tests).
// Screen derivatives are defined only in uniform control flow: use these as a material's nodes, outside If and Loop.
import { float, vec3, mix, max, clamp, smoothstep, dot, sin, sqrt, length, dFdx, dFdy, mx_noise_float,
  mx_fractal_noise_float, positionWorld, positionGeometry, normalWorldGeometry, normalGeometry, normalWorld, vec4, materialColor, materialRoughness, materialMetalness,
  materialNormal } from 'three/tsl';
import { surfaceBump } from './surface.js';

const KINDS = ['paint', 'metal', 'chrome', 'anodised', 'rubber'];
// (chosen: what a shop's well-used, not neglected, equipment looks like, by kind)
const DEFAULTS = {
  paint: { edge: 0.55, grime: 0.5, dust: 0.25, smudge: 0.15, breakup: 0.35, scuff: 0.5, base: 0.5 },
  metal: { edge: 0.5, grime: 0.45, dust: 0.3, smudge: 0.35, breakup: 0.4, scuff: 0.4, base: 0.4 },
  chrome: { edge: 0, grime: 0.25, dust: 0.12, smudge: 0.6, breakup: 0.25, scuff: 0.3, base: 0.3 },
  anodised: { edge: 0.5, grime: 0.4, dust: 0.3, smudge: 0.3, breakup: 0.3, scuff: 0.45, base: 0.4 },
  rubber: { edge: 0.35, grime: 0.3, dust: 0.45, smudge: 0, breakup: 0.3, scuff: 0.3, base: 0.5 },
};
const LAYERS = ['edge', 'grime', 'dust', 'smudge', 'breakup', 'scuff', 'base'];
const PRIMER = [0.12, 0.042, 0.026];   // red oxide (linear)
const METAL = [0.42, 0.43, 0.44];      // bare steel's base colour at metalness 1 (linear)
const DUST = [0.36, 0.34, 0.31];       // concrete dust (linear)
const GRIME = [0.035, 0.03, 0.025];    // oily dirt (linear)
const node = v => (typeof v === 'number' ? float(v) : v);
const vec = v => (Array.isArray(v) ? vec3(...v) : v);
const isNode = v => v != null && v.isNode === true;

function check(fn, o) {
  if (o.kind != null && !KINDS.includes(o.kind)) throw new Error(`${fn}: kind must be one of ${KINDS.map(k => `'${k}'`).join(', ')}, got ${JSON.stringify(o.kind)}`);
  if (o.space != null && o.space !== 'world' && o.space !== 'object') throw new Error(`${fn}: space must be 'world' or 'object', got ${JSON.stringify(o.space)}`);
  for (const k of ['seed', 'scale', 'edgeRadius', 'relief']) if (o[k] != null && !(typeof o[k] === 'number' && Number.isFinite(o[k]))) throw new Error(`${fn}: ${k} must be a finite number, got ${JSON.stringify(o[k])}`);
  if (o.edgeRadius != null && !(o.edgeRadius > 0)) throw new Error(`${fn}: edgeRadius must be above 0 (m), got ${o.edgeRadius}`);
  if (o.scale != null && !(o.scale > 0)) throw new Error(`${fn}: scale must be above 0, got ${o.scale}`);
  for (const k of ['edge', 'cavity']) if (o[k] != null && !isNode(o[k]) && typeof o[k] !== 'number') throw new Error(`${fn}: ${k} must be a float node or a number`);
  if (o.hands != null && !(Array.isArray(o.hands) && o.hands.length === 2 && o.hands.every(Number.isFinite) && o.hands[0] < o.hands[1])) throw new Error(`${fn}: hands must be [lo, hi], world heights in m with lo below hi, got ${JSON.stringify(o.hands)}`);
  if (o.floor != null) {
    const f = o.floor, y = typeof f === 'number' ? f : f?.y ?? 0, reach = typeof f === 'object' ? f?.reach ?? 0.3 : 0.3;
    if (!((typeof f === 'number' || (typeof f === 'object' && f !== null)) && Number.isFinite(y) && Number.isFinite(reach) && reach > 0)) throw new Error(`${fn}: floor must be a world height (m) or { y, reach } with reach above 0 (m), got ${JSON.stringify(f)}`);
  }
  if (o.amount != null) for (const [k, v] of Object.entries(o.amount)) {
    if (!LAYERS.includes(k)) throw new Error(`${fn}: amount has no layer '${k}' (${LAYERS.join(', ')})`);
    if (!(typeof v === 'number' && v >= 0 && v <= 1)) throw new Error(`${fn}: amount.${k} must be a number from 0 to 1, got ${JSON.stringify(v)}`);
  }
}

// The wear's masks as float nodes (curvature in 1/m; edge, chip, bare, cavity, dust, smudge, breakup, scuff, scratch,
// base 0..1).
export function wearMasks(o = {}) {
  check('wearMasks', o);
  const kind = o.kind ?? 'paint', A = { ...DEFAULTS[kind], ...(o.amount ?? {}) };
  const seed = o.seed ?? 0, s = 1 / (o.scale ?? 1), R = o.edgeRadius ?? 0.012;
  const P = o.space === 'object' ? positionGeometry : positionWorld, N = o.space === 'object' ? normalGeometry : normalWorldGeometry;
  const off = vec3(seed * 17.13 + 3.1, seed * 7.77 + 11.9, seed * 29.41 + 5.3);
  const q = P.add(off);
  // curvature (1/m): the normal's change along the screen steps over the steps' length
  const dPx = dFdx(P), dPy = dFdy(P), dNx = dFdx(N), dNy = dFdy(N);
  const reach = dot(dPx, dPx).add(dot(dPy, dPy));
  const curvature = dot(dNx, dPx).add(dot(dNy, dPy)).div(max(reach, float(1e-14)));
  const pixel = sqrt(reach.mul(0.5));   // metres a pixel
  const sharp = float(1).sub(smoothstep(R * 0.6, R * 2.0, pixel));   // the edge is wider than a pixel or so
  const convex = smoothstep(0.5 / R, 1.5 / R, curvature).mul(sharp);
  const concave = smoothstep(0.5 / R, 1.5 / R, curvature.negate()).mul(sharp);
  const edge = clamp(o.edge != null ? convex.add(node(o.edge)) : convex, 0, 1);
  // chips: the edge mask pushed past noise at about 2 cm and 3 mm, and a few knocks out on the faces; the amount moves
  // the threshold (0.5 as drawn, 0 none, 1 most of every edge)
  const big = mx_fractal_noise_float(q.mul(45 * s), 3, 2.1, 0.5), fine = mx_noise_float(q.mul(330 * s));
  // (knocks only chip paint: on bare metal a polished pit would only mirror the dark)
  // at hand height and near the floor (hands, things carried, boots, trolleys): scuffs and grime by the world's height,
  // and more knocks there
  const Y = positionWorld.y;
  let scuff = float(0), scratch = float(0), base = float(0), busy = float(0);
  if (o.hands != null && A.scuff > 0) {
    const [lo, hi] = o.hands;
    const band = smoothstep(lo - 0.12, lo, Y).mul(float(1).sub(smoothstep(hi, hi + 0.12, Y)));
    // (not the whole band: blotches about 8 cm across, where hands go)
    const where = smoothstep(-0.05, 0.45, mx_fractal_noise_float(q.mul(12 * s).add(21.3), 2, 2.0, 0.5));
    scuff = band.mul(where).mul(A.scuff);
    // scratches: two sparse sets of short streaks a little off the horizontal either way (drags and rubs run sideways):
    // noise squeezed across them, about 0.5 mm wide and 4 cm long; drawn only where a pixel resolves them (else they
    // alias into lines)
    const s1 = mx_noise_float(vec3(q.x.mul(25 * s), q.y.mul(1700 * s).add(q.x.mul(380 * s)), q.z.mul(25 * s)).add(vec3(3.3, 0.7, 1.1)));
    const s2 = mx_noise_float(vec3(q.x.mul(25 * s), q.y.mul(1700 * s).sub(q.z.mul(330 * s)).sub(q.x.mul(160 * s)), q.z.mul(25 * s)).add(vec3(8.1, 2.9, 4.4)));
    const seen = float(1).sub(smoothstep(0.00015, 0.0004, pixel));
    scratch = smoothstep(0.6, 0.7, max(s1, s2)).mul(band).mul(where).mul(seen).mul(Math.min(1, A.scuff * 1.6));
    busy = band.mul(A.scuff);
  }
  if (o.floor != null && A.base > 0) {
    const f = o.floor, fy = typeof f === 'number' ? f : f.y ?? 0, reach = typeof f === 'object' ? f.reach ?? 0.3 : 0.3;
    // (a ragged top: the reach varies along the floor by noise at about 30 cm, its edge broken finer)
    const h = Y.sub(fy).div(reach).add(mx_noise_float(q.mul(3.5 * s).add(8.8)).mul(0.3)).add(mx_noise_float(q.mul(40 * s).add(6.1)).mul(0.08));
    const thick = float(1).sub(smoothstep(0, 1, h));
    base = clamp(thick.mul(thick).mul(mx_fractal_noise_float(q.mul(9 * s).add(12.4), 2, 2.0, 0.5).mul(0.6).add(0.7)), 0, 1).mul(A.base);
    busy = max(busy, float(1).sub(smoothstep(0, 1.3, h)).mul(A.base));
  }
  const kn = float(0.74).sub(busy.mul(0.12));
  const knock = kind === 'paint' ? smoothstep(kn, kn.add(0.06), mx_noise_float(q.mul(60 * s).add(7.3)).add(fine.mul(0.12))) : float(0);
  // (and where along the edges: worn stretches and whole ones, by noise at about 40 cm)
  const zone = smoothstep(-0.3, 0.5, mx_noise_float(q.mul(2.5 * s).add(13.7)));
  const score = max(edge.mul(zone).mul(0.95).add(big.mul(0.5)).add(fine.mul(0.2)).sub(0.8), knock.mul(1.1).sub(0.95)).add((A.edge - 0.5) * 0.8);
  const on = A.edge > 0 ? 1 : 0;
  // (the scratches go through the paint to the primer, not to the metal)
  const chip = max(smoothstep(0.0, 0.06, score).mul(on), scratch);
  const bare = smoothstep(0.14, 0.2, score).mul(on);
  // grime in concave curvature and the given cavity, patchy
  const patchy = mx_fractal_noise_float(q.mul(9 * s).add(1.7), 2, 2.0, 0.5).mul(0.5).add(0.5);
  const cav = clamp(o.cavity != null ? concave.add(node(o.cavity)) : concave, 0, 1);
  const cavity = clamp(cav.mul(patchy.mul(0.8).add(0.5)), 0, 1).mul(A.grime);
  // dust on faces looking up (world up), patchy, thicker in the cavities
  const up = smoothstep(0.45, 0.85, normalWorld.y);
  // (coverage by noise at about 25 cm, thinned by a fine grain at about 8 mm: a film, not clouds)
  const dustN = mx_fractal_noise_float(q.mul(4 * s).add(4.2), 2, 2.0, 0.55).mul(0.5).add(0.5);
  const grain = mx_noise_float(q.mul(120 * s).add(2.9)).mul(0.5).add(0.5);
  const dust = clamp(up.mul(smoothstep(0.3, 0.8, dustN)).mul(grain.mul(0.5).add(0.5)).add(cav.mul(up).mul(0.5)), 0, 1).mul(A.dust);
  // smudges: blotches; fingerprints in some of them (ridges 0.5 mm apart along a warped distance), faded under a pixel
  const blot = smoothstep(0.15, 0.6, mx_fractal_noise_float(q.mul(22 * s).add(9.1), 2, 2.0, 0.5));
  const warp = mx_noise_float(q.mul(80 * s)).mul(0.004);
  const ridge = sin(length(q.mul(s).sub(q.mul(s).mul(60).floor().div(60))).add(warp).mul(Math.PI * 2 / 0.0005)).mul(0.5).add(0.5);
  const ridgeSeen = float(1).sub(smoothstep(0.00015, 0.0004, pixel));
  const smudge = clamp(blot.mul(mix(float(1), ridge.mul(0.6).add(0.4), ridgeSeen)), 0, 1).mul(A.smudge);
  // breakup: low and high noise about 1
  const lo = mx_fractal_noise_float(q.mul(3 * s).add(2.2), 2, 2.0, 0.5), hi = mx_noise_float(q.mul(140 * s).add(5.5));
  const breakup = lo.mul(0.6).add(hi.mul(0.4)).mul(A.breakup);
  return { curvature, edge, chip, bare, cavity, dust, smudge, breakup, scuff, scratch, base, pixel };
}

// Wear layered onto a node material (chipped edges, grime, dust, smudges, roughness breakup): sets and returns it.
export function wear(material, o = {}) {
  if (!material || !material.isNodeMaterial) throw new Error('wear: give a node material (MeshStandardNodeMaterial or MeshPhysicalNodeMaterial)');
  check('wear', o);
  const kind = o.kind ?? 'paint', m = wearMasks(o);
  // (the material's own values, its maps with them)
  const baseColor = material.colorNode ?? materialColor, baseRough = material.roughnessNode ?? materialRoughness, baseMetal = material.metalnessNode ?? materialMetalness;
  const primer = vec(o.primer ?? PRIMER), metal = vec(o.metal ?? METAL), dustC = vec(o.dustColor ?? DUST), grimeC = vec(o.grimeColor ?? GRIME);
  let color = baseColor.rgb ?? baseColor, rough = baseRough, metalness = baseMetal;
  if (kind === 'paint') {
    color = mix(mix(color, primer, m.chip), metal, m.bare);
    rough = mix(mix(rough, float(0.62), m.chip), float(0.38), m.bare);
    metalness = mix(mix(metalness, float(0), m.chip), float(1), m.bare);
  } else if (kind === 'metal') {
    // burnished: edges brighter and smoother
    color = mix(color, color.mul(1.25).min(1), m.chip);
    rough = mix(rough, rough.mul(0.55), m.chip);
  } else if (kind === 'anodised') {
    color = mix(color, vec3(0.6, 0.61, 0.62), m.chip);
    rough = mix(rough, float(0.32), m.chip);
    metalness = mix(metalness, float(1), m.chip);
  } else if (kind === 'rubber') {
    color = mix(color, color.add(vec3(0.05, 0.05, 0.048)), m.chip);
    rough = mix(rough, rough.add(0.08).min(1), m.chip);
  }
  // breakup, then smudges (polished metal), scuffs (darker and smoother: skin oil and a rubbed sheen), grime at the base,
  // grime and dust over everything
  rough = clamp(rough.mul(m.breakup.add(1)), 0.02, 1);
  rough = mix(rough, rough.add(0.16).min(0.6), m.smudge);
  color = mix(color, color.mul(0.93), m.smudge);
  color = mix(color, color.mul(0.75), m.scuff.mul(0.8));
  rough = mix(rough, rough.mul(0.6), m.scuff.mul(0.7));
  color = mix(color, mix(grimeC, dustC, 0.35), m.base.mul(0.7));
  rough = mix(rough, float(0.9), m.base.mul(0.8));
  color = mix(color, grimeC, m.cavity.mul(0.85));
  rough = mix(rough, float(0.85), m.cavity);
  color = mix(color, dustC, m.dust.mul(0.6));
  rough = mix(rough, float(0.95), m.dust.mul(0.8));
  metalness = mix(metalness, float(0), max(max(m.dust, m.cavity.mul(0.6)), m.base.mul(0.8)));
  // (a map cut out by its alpha stays cut out)
  material.colorNode = !material.colorNode && material.map ? vec4(color, baseColor.a) : color; material.roughnessNode = rough; material.metalnessNode = metalness;
  if (o.relief > 0 && kind === 'paint') {
    // the paint stands proud of the primer and the primer of the metal: the chips' outline catches the light
    const h = float(1).sub(m.chip).mul(o.relief).add(float(1).sub(m.bare).mul(o.relief * 0.5));
    material.normalNode = surfaceBump(h, material.normalNode ? { normal: material.normalNode } : material.normalMap || material.bumpMap ? { normal: materialNormal } : {});
  }
  return material;
}

export const WEAR_KINDS = KINDS;
export const WEAR_DEFAULTS = DEFAULTS;
