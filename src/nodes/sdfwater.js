// A body of water given as a signed distance field in a box, drawn by marching rays through it (three.js TSL; browser-safe:
// import from 'daedala/nodes/sdfwater'): for breaking waves whose surface folds over itself (a plunging lip, a tube, a
// splash), which no height field can hold. The surface is where the field is zero (negative in water); the field need
// only be right near the surface (a narrow band: further off it may be clamped to +-band).
//
// Each pixel of the box's faces marches the eye's ray through the field (sphere tracing: steps of the distance the field
// gives, a coarse field of the distance to the nearest band skipping empty space) to the water's surface, then follows
// light the way it goes:
//   - reflection: Fresnel's, of the sky and the sun's glitter over the slopes too small to draw (daedala/nodes/sea);
//   - into the water: the ray refracted at the surface (Snell) and marched on through the water until it leaves by another
//     surface, meets something opaque (the reef under the face, a surfer behind the lip: found by the depth buffer, as a
//     screen-space reflection finds what it strikes), or has gone so far that nothing comes back. The path it crossed is the
//     water's thickness there: what lies beyond (the sky through a pitching lip, the wall of the tube seen through it, the
//     reef) is dimmed by Beer-Lambert over it, by wavelength (daedala/solvers/medium's optics: the reds go first, so a thin
//     lip lit from behind is gold-green and a thicker one turquoise), at Fresnel's transmission in and out;
//   - out of the water again and on through the air, to the next surface or what the frame shows behind;
//   - sunlight scattered toward the eye along the path inside: the water's own scattering, the surf's bubbles (aeration),
//     forward-peaked, each bit lit by the sun over its own path in (a march toward the sun through the field): the glow of
//     a lip lit from behind;
//   - aeration (a second field, 0..1: the share of the water that is air, near the surface): bubbles scatter strongly and
//     absorb nothing, so aerated water turns white and opaque as its optical depth grows: the foam ball, the churn where
//     the lip lands.
// Detail finer than the field (the streaks a fast sheet of water carries, the ripples on the tube's wall) comes from a
// small bump of noise laid out along the water's velocity (a third field, m/s), stretched with the flow and carried by it.
//
// Between frames of a baked run each frame's field is carried along its own velocity to the time drawn (semi-Lagrangian:
// frame A read at p - v_A (t - t_A), frame B at p + v_B (t_B - t)) and the two blended, so a lip moving a voxel or more a
// frame does not show twice (slow motion from frames 1/30 s apart).
//
// Safari: a page calls shaderLets(renderer) (daedala/perf/shaderlets) once, after renderer.init() and before anything is drawn.
// Safari refuses a shader whose private variables take more than 8,192 bytes; in a page with every part of this water on, its three
// largest shaders took 31,052, 27,308 and 20,476, and with shaderLets 4,092, 3,804 and 2,924 (counted by privateBytes). They
// read up to 19 textures, where a device made without limits asked for gives 16.
//
// createSdfWater({ box: { origin: [x, y, z] (its corner, before the turn), size: [x, y, z] (m), yaw (radians about y, at the
//   origin; the box's x turned toward -z by yaw as three's rotation.y does) }, fields: { sdf, aeration?, velocity? }
//   (THREE.Data3DTexture or Storage3DTexture over the box: sdf in metres (or scaled: sdfScale), aeration 0..1, velocity
//   m/s in the box's own axes; each may be a pair [A, B] for blending), band (m: the field's clamp), voxel (m), coarse
//   (THREE.Data3DTexture: per cell of `coarseCell` m from the box's corner (spanning the box if no coarseCell is given), the
//   distance (m) from the cell to the nearest band, or null), coarseTop (the coarse field's second channel: per cell the top
//   of the water (m, the box's y) over its column and its eight neighbours; coarseTops ({ layer, reach: [near, far] m }, opt-in: that
//   height to the voxel, by columns of half a cell, over the water within two reaches, in four more layers of the same texture: overTops below); with coarseCell, a ray in the air above it steps a
//   cell across at a time), env:
//   { sunDir, sunColor, sky(dir), ambient, wind: { dir, speed } }, medium (daedala/solvers/medium), ior, steps, inSteps,
//   detail (0..: the streaks' strength), turbid (1/m: scattering by what the water carries, besides aeration), ocean:
//   { medium, weight: (pWorld) -> TSL 0..1, mid: { medium, weight } } (opt-in: the optics blended toward the ocean's by
//   weight at each hit, turbid faded with it, as a page's surface blends its waters by depth; mid: a water between, by its
//   own weight first),
//   bubbleScatter (1/m at aeration 1), bubbles: { voidAt1, radius (m), radiusChannel, radiusScale } (the aeration as a
//   void fraction in bubbles of that size: bubbleScatter 1.5 voidAt1 / radius, and the white the bubbly water's diffuse
//   reflectance; radiusChannel: a channel of the aeration's texture holding radius / r32 over radiusScale, the cell's own
//   bubbles' Sauter mean radius r32, so b = 1.5 alpha / r32 sample by sample; the surface foam stays on the aeration), foam: ({ p, n, aer, vel, flow, tear, before, top, air, young, footprint, sunVis, skyVis }) -> { cover, color } (surface foam,
//   optional; flow() and tear(): the velocity as what lies on the surface is carried by it, and the size of its gradient (1/s), read when called; before(age, j): where the water there was age s ago, along its own way (j, with below.carry: the place's number, whose way back is then worked out once for all who ask); young (with crest): the share of aer that
//   comes of a lip's edge breaking up there now; footprint: a pixel's width there, m, where the eye's own ray meets it; sunVis and skyVis (vec3): the share of the sun's and the sky's light the water about the point lets reach it),
//   aerationChannel ('x', or 'y' when aeration shares the distance's texture), aerationFloor (0..1: aeration under it read as
//   none, the rest rescaled; for a measure that also reads thin sheets as aerated), host: { height: (xz) -> TSL world y of the
//   page's own water surface (as drawn, its wind chop on it), overlap (m, 1), ramp (m, 4) } (one owner to every column of
//   water: the page's surface outside the box and overlap in from its sides, this water everywhere over the box; in the
//   overlap the two are one surface, this one fading in over the page's, its field running to its own over the next ramp;
//   in time by U.hostW, 0 to 1: the page is to hide its own surface past the overlap once U.hostW reaches JOIN_T),
//   chopMinCos (the least cosine the pixel's footprint on the surface is taken at, 0.15), sparkle
//   ({ time, density, rate }: the sun's glitter in single glints, as sea.js's glitterSparkle), reflectEntry (true: a
//   reflected ray that meets water again is partly reflected there too, by Fresnel at the angle it meets it, not all taken in),
//   normalBlurFootprint (k: the normal's blur reach grown to k pixel footprints where larger, at most 4 m), normalBlurAngle
//   (rad: the blur's reach from the stored distance's step, band / 127 / angle, and at least 3 voxels), chopDisplace
//   (with chop: the surface moved by the wind sea's vertical displacement, as the page moves its own), riseChannel ('w', with it and the
//   aeration in the distance's texture: that channel holds, a voxel, (the stored distance a voxel up less a voxel down) / 2, so the slope the
//   wind sea needs comes with the march's own read, not by six more; the page fills it), exitSpread (true: the far side's ripples too small to draw
//   spread the edge between what gets out and what is all reflected, exitTable), exitRest (0.05: what is left of a ray is
//   followed only while it could still show that share of the light beyond), behind (with exitSpread; { follow, later, foam, horizon,
//   blur, light, steps (256) }, each false by default: what is seen out through the far side. follow: the way out is followed until it meets
//   water, a thing in the scene or the box's side; without it 24 steps, then the open sky. later: the later ways out followed too.
//   foam: the water met is drawn with its bubbles and foam. horizon: light that leaves about the level is shared between
//   the sky and the sea by the ripples too small to draw. blur: the far side's normal smoothed by the near side's rule,
//   normalBlur; without it a difference over normalStencil voxels each way, which in a sheet thinner than that crosses it. light: the
//   water met has the light that reaches it, the sun's through it too, by the laws of the water the eye meets; without it a deep level sea's;
//   or a node: the deep level sea's and that much more, for a page that knows how much comes through and cannot spare the march),
//   thinNormal (true: a normal in a sheet thinner than its differences are long is taken over half a voxel), entrySpread (true, with
//   exitSpread: the near face's ripples too small to draw spread the light on its way in too, by the slopes they spread the reflection by), joinNear (debugging the join to the page's surface), leaveDrop
//   (true: the bed and what stands in the water, seen out through its surface, at 1 / n^2 of their radiance: light spreads as it
//   leaves water. Their own light is then to be what reaches them in the water), sunEnters (true, without o.light: the sun's light
//   scattered in the water counts the share the surface lets in, the area it shines on there (a sun at a slant is spread over more of
//   it) and the 1 / n^2 it loses leaving), bodyView (the
//   water's own light as sea.js waterLight's bodyView reckons it: out through the surface once), turbidAt ((pWorld)
//   -> TSL 1/m: what the water carries at the hit, in place of turbid, as the page's own surface reckons it),
//   reflectFar (m, 18: how far a reflected ray is followed through water for its tint: a lip overhead is within a few
//   metres, the next swells along a low look tens of metres off), evenWays (true: the water a ray crosses on its way, the reflected one's, the sun's and the
//   sky's to foam, is looked for in steps that bring the ray to its end; false, for comparing: by the distance alone, which crept near a surface and
//   ran out of steps before the water behind it), facetMirror (opt-in: what this surface itself mirrors is the one ray of the drawn facet, followed
//   through the water by those older steps, and the water it meets taken as level; whatever lobe, skyline and evenWays say holds for all else. A
//   lobe's light followed along one ray changes with a hard edge from a facet whose ray goes out past a lip to its neighbour whose ray meets
//   the lip's inside: pale flecks on a wave's face), minFacing (the least cosine a shading normal is tilted
//   to face the eye at, 0.08: at a look along the water from its
//   level all of the sea is seen at less, and the tilt took Fresnel's reflectance from about 0.9 down to under 0.6),
//   bedHeight: (xz world) -> TSL world y of the sea floor (a ray inside the water stops there: the reef seen through the
//   water, its colour from the frame, or solidColor(p) when given; foldBed (true: where the bed lies outside the
//   picture, its colour from the picture folded over at the edge, foldIntoFrame), normalStencil (voxels, 1.5: the normal's differences
//   taken this far apart, which smooths a level set's bumps finer than it), chop (daedala/solvers/windwaves: the page's
//   wind sea drawn on this surface as on its own, for a run that carries none of it), scene: { color: (uv) -> vec3, viewZ:
//   (uv) -> float, texel: (uv) -> uv } (the frame behind the water, when it is drawn in a pass of its own; the frame being drawn if not; texel, where
//   color is read between texels: the middle of the one viewZ reads at a point, so that a thing in the water has its own colour and none of what is behind it),
//   coneSteps (2: the eye's march never steps less than this many pixels' width at its distance), peel (a peeling
//   wave's pattern carried along the box's x by setFrames' peelA, peelB in place of its water's x velocity), extent ([x, y, z] m:
//   what the fields' textures span from the box's corner, when they reach past it along x; box.size if not given), foamTop (m, with bubbles and foam: the air in the water's top foamTop metres is the foam's: the hook gets it as top, its optical depth, and air, metres of air, and the
//   water's own white leaves it out), velocityBlocks (m: the velocity
//   stored once to a block this wide on a grid twice as fine, its w 1 where one is held: flow and tear read it straight between the blocks' middles), inset: {
//   at (m along the textures' x where a second pair's region starts), width (m: the box's x each of its frames covers),
//   feather (m, 2.4) } (a finer run of a part of the box drawn over the base pair there: setFrames' inset), normalBlur (m, 0: off; the shading normal's
//   slope also taken along the surface this far each way, for a field whose surface carries bumps of its reconstruction
//   (a particle run's level set) that are no part of the water: the outline keeps them, the light does not) })
//   , below ({ foamThickness }: a second mesh, `below`, with a program of its own: this water for a camera in it),
//   press ({ near(eye, dir, by) -> TSL bool, down(pWorld, d) -> TSL m, steep -> TSL, the most `down` changes in a metre }: something lies on the water and presses its surface down, a board, which the
//   run knows nothing of: the surface is drawn `down` lower, along its normal, for the eye's rays that `near` lets through; d: how far the place is over the run's own surface (m, under 0 in the
//   water), so that a shape can be cut out of the water whatever stands over it: down = max(shape(p) - d, 0), shape the distance into the cut. Drawing alone: the light's rays and every
//   read of the field from outside keep the run's own. apart (true), dry(pWorld) -> TSL bool: the looks `near` lets through get a mesh and a program of their own, `pressed`, hidden until
//   drawPressed(on) shows it and has the first one leave them out (by: m further out, for the edge where the two meet). All that press costs is in it, and the first pays next to nothing, when nothing lies on the
//   water and while something does; of the pressed water it knows only, by `dry`, whether a thing seen through the water stands in its air), moreAir (({ p: pWorld }) -> TSL aeration: air the run knows nothing of, as in a board's track, added to the surface's own where the foam is laid),
//   skyline (({ p: pWorld, ray: the mirrored ray, world }) -> { angle, weight } (TSL): how high the wave stands over the level as seen from the point along that ray's way over the ground (rad), and how far that
//   is to be gone by, 0..1: 1 where the point is the topmost water of its column, 0 under a lip and on faces so steep that their rays go far to the side of the look). There the mirror shows the sky past that line and the wave's own water under it by shares, over the slopes too small to draw (sea.js skyShare), the very
//   rule the page's sea before the wave goes by (seaSurface's beyond), so the two meet without a seam; elsewhere, and without it, the one ray says all or nothing. It may give `open` as well, for skyOn: { sun (0..1), glow (vec3):
//   how much of a low sun and of the glow about it stands over the wave as seen from the point, far (m): the water on the way toward them past where this water's own walk ends }), skyOn (({ normal, up, glow, sun, air }) -> TSL
//   vec3: the light on a facet of white water facing `normal` from all but the sun, for a sky brighter about a low sun than elsewhere: `up` (vec3) of the light from above reaches the point through the water, `glow` (vec3) of that from about
//   the sun, `sun` (vec3) is the sun's own there on a facet square to it, `air` the aeration. In place of `ambient` for the bubbles; the foam hook is then told `glowVis` with sunVis and skyVis, and both that and sunVis go by
//   lowLightThrough), foamOwnLoss (true: the light that
//   comes through water to foam and to clouds of bubbles is dimmed by what the water absorbs and throws back alone. They are lit from all sides, over metres, so what is scattered out of one ray comes in from its
//   neighbours; without it by the whole beam's loss, which is right for an image: the sun's glint, the mirrored sky)
// -> { mesh, below, pressed, drawPressed(on), U: { blend (0..1 from A to B), tauA, tauB (s), time }, setFrames({ blend, tauA, tauB, peelA, peelB, inset: {
//      blend, tauA, tauB, peelA, peelB, x0A, x0B (m: where each of its frames starts along the box's x; null: the base's own
//      frame in that slot) } or null }),
//      lightThrough(pWorld, dirWorld) -> vec3 (the light let through this water along a ray: 1 where none is crossed),
//      inWater(pWorld) -> TSL float (1 inside the water), footprint(xz, margin) -> TSL float (1 over the box, margin in),
//      distanceAt(pWorld) -> TSL float (the field's distance, m) }
import * as THREE from 'three/webgpu';
import { fract, cameraWorldMatrix, textureSize, textureLoad, ivec2, floor, sign, uniformArray, textureStore, instanceIndex, uvec3, ivec3, log, Fn, If, Loop, Break, Discard, property, float, int, vec2, vec3, vec4, uniform, texture3D, bool, normalize, dot, cross, length, max, min, abs, exp, mix, clamp, select, smoothstep, refract, reflect, sqrt, pow, positionWorld, cameraPosition, cameraViewMatrix, cameraProjectionMatrix, cameraNear, cameraFar, viewZToPerspectiveDepth, viewZToReversedPerspectiveDepth, viewportSharedTexture, mx_noise_float, screenUV, screenSize } from 'three/tsl';
import { sceneViewZ } from './water.js';
import { fresnel, fresnelJS, sunGlitter, glitterSparkle, sunImage, skyReflection, skyShare, waveFace, hgPhase, waterPhase, seaOptics, mixOptics, rrsWith, chopOnFace, slopeAccount, undrawnSlopes, windFrame, PHASE_G, forwardOrders, seaFromBelow, SEA_IOR } from './sea.js';
import { puffScatter } from './spray.js';
import { carriedBack, laceCopies } from './foam.js';

const node = v => (typeof v === 'number' ? float(v) : v);

// (o.host: the share of U.hostW by which this water has faded in over the page's surface; its field runs to the run's own
// over the rest: chosen)
export const JOIN_T = 0.4;
// A place in the picture for one outside it (TSL, uv): mirrored at the edge it passed, and folded to and fro within `strip` of the
// picture's width or height from it (0.15, chosen), so what is read is the same kind of thing as just inside, whole at the edge, and
// never a row or a column drawn out into streaks. Not what is really there, which the picture does not hold.
export const foldIntoFrame = (uv, strip = 0.15) => {
  const fold = e => abs(fract(e.div(2 * strip).add(0.5)).sub(0.5)).mul(2 * strip), one = u => select(u.lessThan(0), fold(u.negate()), select(u.greaterThan(1), float(1).sub(fold(u.sub(1))), u));
  return vec2(one(uv.x), one(uv.y)).clamp(0.001, 0.999);
};
// What the picture seen out through the water loses, 1/m (TSL): the medium's own extinction, some of the scattered light still in it;
// with a light volume on, absorption and the whole scattering, since the scattered light is then the volume's to give.
export const seenExtinction = (opt, turbid, lightVolume) => lightVolume ? opt.absorption.add(opt.scatter).add(turbid) : opt.extinction.add(turbid.mul(0.3));
// Light in the water meeting its surface from below where the surface has ripples too small to draw (their mean square slope
// an axis v): a flat surface lets it out up to 48 degrees off its normal and reflects it all beyond, a hard edge every ripple tears; real
// ripples spread it into a band. The share let out and the mean way it goes, each facet of the ripples counted as much as its area
// turned to the ray: for one v they depend on the ray's angle to the surface alone, so they are summed once, over the slopes both
// ways, for EXIT_N angles, closest together about the critical one. (Against a path count of the sky seen through a breaking wave with
// rippled surfaces, the picture dimmed by seenExtinction without a light volume, green: 0.64 to 1.63 of the count over 3.5 to 5 m of
// water, in the middle 0.95; 2.4 over 8.8 m, two rays; about 0.7 on the face from in front, five rays. Known errors: the light
// volume's to mend.)
const EXIT_N = 65;
// one angle, its cosine c: [the share let out, the way out along the normal and along the surface, both times that share, the
// second over the angle's sine, to which it goes straight as the ray nears the normal] (plain JS); with `spread`, how the ways out
// lie about their mean instead: the mean squares across it, in the plane of the ray and the normal and out of it, their lean
// (the third moments: the first cubed, the first by the second squared) and their fourth (the first's, both squared, the second's)
function exitShareJS(c, v, ior = SEA_IOR, spread = false) {
  c = Math.min(c, 0.99999); const si = Math.sqrt(1 - c * c), sd = Math.sqrt(Math.max(v, 1e-9)), R = [0, 0, 0], P = []; let W = 0;
  for (let i = -100; i <= 100; i++) for (let j = 0; j <= 20; j++) {
    const u = i / 25, w = j / 5, zx = u * sd, zz = w * sd, L = Math.hypot(1, zx, zz), pr = c + si * zx; if (pr <= 0) continue;
    const A = Math.exp(-(u * u + w * w) / 2) * pr * (j ? 2 : 1), ci = Math.min(pr / L, 1), q = 1 - ior * ior * (1 - ci * ci); W += A; if (q <= 0) continue;
    const ct = Math.sqrt(q), rs = (ior * ci - ct) / (ior * ci + ct), rp = (ior * ct - ci) / (ior * ct + ci), t = A * (1 - (rs * rs + rp * rp) / 2), m = (ct - ior * ci) / L;
    R[0] += t; R[1] += t * (ior * c + m); R[2] += t * (ior * si + m * zx) / si;
    if (spread) P.push([t, ior * c + m, ior * si + m * zx, m * zz]);
  }
  if (spread) {
    if (!(R[0] > 0)) return [1e-6, 1e-6, 0, 0, 3e-12, 1e-12, 3e-12];
    const a = R[1] / R[0], b = R[2] * si / R[0], l = Math.hypot(a, b), M = [0, 0, 0, 0, 0, 0, 0];
    for (const [t, x, y, z] of P) { const q = ((y - b) * a - (x - a) * b) / l; M[0] += t * q * q; M[1] += t * z * z; M[2] += t * q ** 3; M[3] += t * q * z * z; M[4] += t * q ** 4; M[5] += t * q * q * z * z; M[6] += t * z ** 4; }
    return M.map(x => x / R[0]);
  }
  return W > 0 ? R.map(x => x / W) : R;
}
// the table for a v (a number), and its reading: d the ray's direction, n the surface's normal out of the water -> { T, dir } (TSL); with
// `spread` also level: of the light's heights (the y of its unit directions, y up) the mean, the spread, the lean and the excess
// of the fourth moment over a normal curve's (belowLevel)
export function exitTable(v, ior = SEA_IOR, spread = false) {
  const edge = Math.sqrt(1 - 1 / (ior * ior)), wide = Math.sqrt(Math.max(v, 1e-9)) / 4, lo = Math.asinh(edge / wide), hi = Math.asinh((1 - edge) / wide);
  const at = i => Math.min(1, Math.max(0, edge + wide * Math.sinh(-lo + (lo + hi) * i / (EXIT_N - 1))));
  const tab = uniformArray(Array.from({ length: EXIT_N }, (_, i) => new THREE.Vector4(...exitShareJS(at(i), v, ior), 0)), 'vec4');
  const M = spread ? Array.from({ length: EXIT_N }, (_, i) => exitShareJS(at(i), v, ior, true)) : null, m3 = M && uniformArray(M.map(x => new THREE.Vector4(...x.slice(0, 4))), 'vec4'), m4 = M && uniformArray(M.map(x => new THREE.Vector4(...x.slice(4), 0)), 'vec4');
  return (d, n) => {
    const co = dot(d, n).toVar(), x = co.clamp(0, 1).sub(edge).div(wide), ash = log(abs(x).add(sqrt(x.mul(x).add(1)))).mul(sign(x));
    const k = ash.add(lo).mul((EXIT_N - 1) / (lo + hi)).clamp(0, EXIT_N - 1.001).toVar(), i = int(floor(k)), e = mix(tab.element(i), tab.element(i.add(1)), fract(k)).toVar();
    const mean = n.mul(e.y.add(1e-6)).add(d.sub(n.mul(co)).mul(e.z)).toVar(), dir = normalize(mean).toVar();
    if (!M) return { T: e.x, dir };
    // (the plane's own way along the surface, t; across the mean in the plane, p; out of it, b: their heights)
    const m = mix(m3.element(i), m3.element(i.add(1)), fract(k)).toVar(), f = mix(m4.element(i), m4.element(i.add(1)), fract(k)).toVar(), ty = d.y.sub(n.y.mul(co)).div(sqrt(max(float(1).sub(co.mul(co)), 1e-6))), dn = dot(dir, n);
    const py = ty.mul(dn).sub(n.y.mul(sqrt(max(float(1).sub(dn.mul(dn)), 0)))).toVar(), by2 = max(float(1).sub(n.y.mul(n.y)).sub(ty.mul(ty)), 0).toVar();
    const sd = sqrt(max(m.x.mul(py).mul(py).add(m.y.mul(by2)), 1e-8)).toVar();
    const p2 = py.mul(py), s2 = sd.mul(sd), lean = m.z.mul(p2).mul(py).add(m.w.mul(py).mul(by2).mul(3)).div(s2.mul(sd)), excess = f.x.mul(p2).mul(p2).add(f.y.mul(p2).mul(by2).mul(6)).add(f.z.mul(by2).mul(by2)).div(s2.mul(s2)).sub(3);
    return { T: e.x, dir, level: vec4(mean.y.div(max(e.x, 1e-6)), sd, lean, excess) };
  };
}

// One way out by the same table's rule, summed for the very angle, and several mixed by their shares (plain JS, for tests: what the
// shaders do with exitTable and entrySpread): { T, level: [mean, spread, lean, excess] of the heights }
export function exitLevelJS(d, n, v, ior = SEA_IOR) {
  const co = d[0] * n[0] + d[1] * n[1] + d[2] * n[2], [T, a, b] = exitShareJS(co, v, ior), [m2, w2, m3, mw, m4, mww, w4] = exitShareJS(co, v, ior, true);
  const mean = n.map((x, i) => x * (a + 1e-6) + (d[i] - x * co) * b), l = Math.hypot(...mean), dn = mean.reduce((q, x, i) => q + x * n[i], 0) / l, ty = (d[1] - n[1] * co) / Math.sqrt(Math.max(1 - co * co, 1e-6));
  const py = ty * dn - n[1] * Math.sqrt(Math.max(1 - dn * dn, 0)), by2 = Math.max(1 - n[1] ** 2 - ty * ty, 0), s = Math.sqrt(Math.max(m2 * py * py + w2 * by2, 1e-8));
  return { T, level: [mean[1] / Math.max(T, 1e-6), s, (m3 * py ** 3 + 3 * mw * py * by2) / s ** 3, (m4 * py ** 4 + 6 * mww * py * py * by2 + w4 * by2 * by2) / s ** 4 - 3] };
}
export function mixLevelsJS(ways) {
  const T = ways.reduce((q, w) => q + w.T, 0), M = [0, 0, 0, 0], at = ways[0].level[0];
  for (const { T: t, level: [m, s, lean, ex] } of ways) { const d = m - at, s2 = s * s; M[0] += t * d; M[1] += t * (s2 + d * d); M[2] += t * (lean * s2 * s + 3 * d * s2 + d ** 3); M[3] += t * ((ex + 3) * s2 * s2 + 4 * d * lean * s2 * s + 6 * d * d * s2 + d ** 4); }
  const [a, b, c, e] = M.map(x => x / Math.max(T, 1e-9)), v = Math.max(b - a * a, 1e-8), q = Math.sqrt(v);
  return { T: T / ways.length, level: [at + a, q, (c - 3 * a * b + 2 * a ** 3) / (v * q), (e - 4 * a * c + 6 * a * a * b - 3 * a ** 4) / (v * v) - 3] };
}

// A water's normal at q by its field, as the shaders take it (plain JS, for tests): at(p) the distance (m) at a point; the difference over
// `stencil` m each way, then, with `reach`, its slope along the surface taken over that far each way (kept as it was where a point
// there is near the band's end)
export function fieldNormalJS(at, q, { stencil, reach = 0, band }) {
  const add = (p, v, s) => p.map((x, i) => x + v[i] * s), unit = v => { const l = Math.hypot(...v); return v.map(x => x / l); }, cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const n0 = unit([0, 1, 2].map(i => { const e = [0, 0, 0]; e[i] = 1; return at(add(q, e, stencil)) - at(add(q, e, -stencil)); })); if (!reach) return n0;
  const t1 = unit(cross3(n0, Math.abs(n0[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])), t2 = cross3(n0, t1), d = [t1, t2].map(t => [at(add(q, t, reach)), at(add(q, t, -reach))]);
  if (d.flat().some(x => Math.abs(x) >= band * 0.85)) return n0;
  return unit(n0.map((x, i) => x + (t1[i] * (d[0][0] - d[0][1]) + t2[i] * (d[1][0] - d[1][1])) / (2 * reach)));
}

// Four ways in the water (W: vec4s, a direction and its share) at a meeting with the surface, normal n out of the water: the share let out
// and where it goes, mixed by the shares as mixLevelsJS mixes them; each one's own share let out is taken from it and what is left of it
// sent back, so W is then the ways inside the water (TSL, in a function)
export const mixedExit = (W, exitAt, n, spread) => {
  const all = float(0).toVar(), T = float(0).toVar(), dir = vec3(0).toVar(), M = vec4(0).toVar(), at = float(0).toVar(), nn = n.negate();
  Loop(4, ({ i }) => {
    const k = int(i), w = select(k.equal(0), W[0], select(k.equal(1), W[1], select(k.equal(2), W[2], W[3]))).toVar(), e = exitAt(w.xyz, n), t = w.w.mul(e.T).toVar();
    all.addAssign(w.w); T.addAssign(t); dir.addAssign(e.dir.mul(t));
    if (spread) {
      const l = e.level.toVar(); If(k.equal(0), () => { at.assign(l.x); });
      const D = l.x.sub(at).toVar(), s = l.y, s2 = s.mul(s).toVar(), D2 = D.mul(D).toVar();
      M.addAssign(vec4(D, s2.add(D2), l.z.mul(s2).mul(s).add(D.mul(s2).mul(3)).add(D2.mul(D)), l.w.add(3).mul(s2).mul(s2).add(D.mul(l.z).mul(s2).mul(s).mul(4)).add(D2.mul(s2).mul(6)).add(D2.mul(D2))).mul(t));
    }
    const next = vec4(reflect(w.xyz, nn), w.w.mul(float(1).sub(e.T))).toVar();
    W.forEach((q, j) => If(k.equal(j), () => { q.assign(next); }));
  });
  const m = M.div(max(T, 1e-9)).toVar(), some = T.greaterThan(1e-6), v = max(m.y.sub(m.x.mul(m.x)), 1e-8).toVar(), sd = sqrt(v).toVar(), a2 = m.x.mul(m.x).toVar();
  const out = { T: T.div(max(all, 1e-6)).toVar(), dir: select(some, normalize(dir.add(vec3(0, 1e-9, 0))), n).toVar() };
  if (spread) out.level = select(some, vec4(at.add(m.x), sd, m.z.sub(m.x.mul(m.y).mul(3)).add(a2.mul(m.x).mul(2)).div(v.mul(sd)), m.w.sub(m.x.mul(m.z).mul(4)).add(a2.mul(m.y).mul(6)).sub(a2.mul(a2).mul(3)).div(v.mul(v)).sub(3)), vec4(0, 1, 0, 0)).toVar();
  return out;
};

/** What clear water with so much turbidity takes from light that goes through it without being turned back, per m (vec3): its absorption and what its scatter turns aside. */
export const ownLoss = (optics, turbid) => optics.absorption.add(optics.scatter.add(vec3(turbid)).mul(1 - PHASE_G));
/** How much of the light from about a low sun reaches white water through `way` metres of a wave, on the straight way toward the sun; `loss`: ownLoss, vec3. Besides that loss it is met at the wave's faces and leaks
 *  out of them: by rays through a recorded wave, 160 places at four moments, 0.6 of what the loss alone lets by after 1 to 10 m, a third at 12, nothing past 15. */
export const lowLightThrough = (way, loss) => exp(loss.mul(way).negate()).mul(float(1).sub(smoothstep(0, 1.5, way).mul(0.4))).mul(smoothstep(15, 10, way));
// What of such light goes below the level, by its heights' mean, spread, lean and excess (exitTable's level): a normal curve with its first
// corrections (Edgeworth's) -> { below (0..1), density (the normal curve's at the level) } (TSL). Against many rays through a flat rippled
// sheet of any slant (slope variance 0.012 to 0.03, 596 cases): 0.3 points of share off in the middle, nine in ten within 0.9, 1.6 at worst
export const belowLevel = level => {
  const z = level.x.div(level.y).negate().clamp(-6, 6).toVar(), density = exp(z.mul(z).mul(-0.5)).mul(0.39894).toVar();
  const P = float(1).div(float(1).add(exp(z.mul(1.5976).add(z.mul(z).mul(z).mul(0.07056)).clamp(-40, 40).negate())));
  const z2 = z.mul(z), fix = level.z.div(6).mul(z2.sub(1)).add(level.w.div(24).mul(z).mul(z2.sub(3))).add(level.z.mul(level.z).div(72).mul(z).mul(z2.mul(z2).sub(z2.mul(10)).add(15)));
  return { below: P.sub(density.mul(fix)).clamp(0, 1).toVar(), density };
};

// The sun's light in the water per unit of it across the beam above, by the surface's normal and the ripples on it (slope variance v),
// and what of it scattered there leaves again: .x what the surface lets in, .y the area (cos in air over cos in water), .z 1 / n^2.
// The cosine is the ripples' mean area turned to the sun or from it (a sheet lit from behind lets it in through its far side, taken as
// lying along the near one); the normal distribution's integral by a logistic fit (within 2e-4)
export const sunEntered = (n, l, v, ior) => {
  const m = dot(n, l), g = sqrt(max(float(1).sub(m.mul(m)), 1e-4).mul(v)), x = m.div(g), P = float(1).div(float(1).add(exp(x.mul(1.5976).add(x.mul(x).mul(x).mul(0.07056)).clamp(-40, 40).negate())));
  const c = g.mul(exp(x.mul(x).mul(-0.5)).mul(0.79788)).add(m.mul(P.mul(2).sub(1))).clamp(1e-3, 1);
  return vec3(float(1).sub(fresnel(c, ior)), c.div(sqrt(float(1).sub(float(1).sub(c.mul(c)).div(ior * ior)))), float(1 / (ior * ior)));
};

export function createSdfWater(o) {
  const { box, band = 0.4, voxel = 0.1, env, medium } = o, ior = o.ior ?? SEA_IOR;
  const [sx, sy, sz] = box.size, yaw = box.yaw ?? 0;
  const pair = t => (t == null ? null : Array.isArray(t) ? t : [t, t]);
  const F = { sdf: pair(o.fields.sdf), aer: pair(o.fields.aeration), vel: pair(o.fields.velocity) };
  const U = {
    origin: uniform(new THREE.Vector3(...box.origin)), cosY: uniform(Math.cos(yaw)), sinY: uniform(Math.sin(yaw)),
    blend: uniform(0), tauA: uniform(0), tauB: uniform(0), time: uniform(0), peelA: uniform(0), peelB: uniform(0),
    inOn: uniform(0), inBlend: uniform(0), inTauA: uniform(0), inTauB: uniform(0), inPeelA: uniform(0), inPeelB: uniform(0), inX0A: uniform(0), inX0B: uniform(0),
    inLo: uniform(0), inHi: uniform(0), coarseMargin: uniform(0), hostW: uniform(1), apart: uniform(0),
    // (o.bubbles: { voidAt1, radius }: the aeration read as the air's volume fraction, voidAt1 at an aeration of 1, in
    // bubbles of that radius: they scatter b = 1.5 alpha / r per metre (geometric optics: extinction efficiency 2 over a
    // sphere's cross-section, 2 pi r^2 n with n = alpha / (4/3 pi r^3)), so bubbleScatter, b at an aeration of 1, is
    // 1.5 voidAt1 / radius; else bubbleScatter as given, 60 if not)
    detail: uniform(o.detail ?? 1), turbid: uniform(o.turbid ?? 0.4), bubbleScatter: uniform(o.bubbleScatter ?? (o.bubbles ? 1.5 * o.bubbles.voidAt1 / o.bubbles.radius : 60)),
    sdfScale: uniform(o.sdfScale ?? 1),
  };
  const size = vec3(sx, sy, sz);
  // world <-> the box's frame (a turn about y at the origin: three's rotation.y = yaw)
  const toBox = p => { const q = p.sub(U.origin); return vec3(q.x.mul(U.cosY).sub(q.z.mul(U.sinY)), q.y, q.x.mul(U.sinY).add(q.z.mul(U.cosY))); };
  const dirToBox = d => vec3(d.x.mul(U.cosY).sub(d.z.mul(U.sinY)), d.y, d.x.mul(U.sinY).add(d.z.mul(U.cosY)));
  const dirToWorld = d => vec3(d.x.mul(U.cosY).add(d.z.mul(U.sinY)), d.y, d.z.mul(U.cosY).sub(d.x.mul(U.sinY)));
  const toWorld = q => U.origin.add(dirToWorld(q));
  // (the fields' textures may reach past the box along its x: o.extent, m from its corner (a second region there, o.inset);
  // the coarse field is the box's own)
  const uvw = q => q.div(vec3(...(o.extent ?? box.size)));
  const tap = (t, q) => texture3D(t, uvw(q), 0);
  const ach = o.aerationChannel ?? 'x';   // (aeration packed beside the distance in one texture: 'y')
  const rch = o.bubbles?.radiusChannel ?? null, rScale = o.bubbles?.radiusScale ?? 1;
  // (aerationFloor: the share below which a field's aeration is taken as none, for a measure that also reads thin sheets
  // and curved surfaces as aerated; rescaled to 0..1 above it)
  const aFloor = o.aerationFloor ?? 0;
  // (the distance and the aeration together: one read a frame where they share a texture)
  const shared = F.aer && F.aer[0] === F.sdf[0] && F.aer[1] === F.sdf[1];
  // A pair of frames as read (the base pair, or o.inset's): frame A at the point's x less sA, B at its x plus sB (each
  // frame's own place for a point of the box: the peel's move, and for the inset its region in the textures), blended by
  // `blend`, each carried along its velocity for tauA, tauB s.
  // (each frame carried only where that frame has water at the point, or within a voxel and a half of its surface: the
  // velocity field, read through its filter on a grid coarser than the distance's, reaches into the air beside the water,
  // and carried by it the air in a tube's pocket read as water a few decimetres off: with frames 0.1 s apart, a camera in
  // the pocket was drawn under water. The air stays where its own frame has it)
  // (o.peel: a peeling wave is a pattern moving along the box's x at the peel's speed faster than its water: each frame's
  // field carried along x by the peel's own move between the frame's time and the time drawn (sA, sB), its water's
  // velocity kept across and up; the unadvected reads (normals, paths, aeration) are moved by it too, so they and the
  // outline agree)
  // (o.velocityBlocks (m): the velocity stored once to a block this wide, on a grid twice as fine that holds it twice each way: read as it lies there it runs
  // in stairs, flat for half a block and steep for the next. Between the middle of one block and the next the straight line between the two is the fine
  // grid's own between the last cell of the one and the first of the other: the place is moved there, the read the same one)
  const VB = o.velocityBlocks ?? 0, unstep = q => { if (!VB) return q; const f = q.div(VB).sub(0.5), i = floor(f); return i.mul(2).add(1.5).add(f.sub(i)).mul(VB / 2); };
  // (o.riseChannel ('w'), with chopDisplace and the aeration in the distance's texture: that channel holds, per voxel, half the difference of the
  // stored distance a voxel up and a voxel down. The difference a voxel each way of a field read straight between its voxels is the voxels' own
  // differences read straight between them: so the slope chopDisplace needs is in the read the march makes, the same but for the channel's steps)
  const RC = o.riseChannel && o.chop && o.chopDisplace && shared ? o.riseChannel : null;
  const pairReader = P => {
    const atA = q => vec3(q.x.sub(P.sA), q.y, q.z), atB = q => vec3(q.x.add(P.sB), q.y, q.z);
    const carry = (k, q) => tap(F.vel[k], q).xyz.mul(smoothstep(voxel * 1.5, 0, tap(F.sdf[k], q).x.mul(U.sdfScale)));
    const keepX = m => (o.peel ? vec3(0, m.y, m.z) : m);
    const fast = q => mix(tap(F.sdf[0], atA(q)).x, tap(F.sdf[1], atB(q)).x, P.blend).mul(U.sdfScale);
    const aer = q => (F.aer ? clamp(mix(tap(F.aer[0], atA(q))[ach], tap(F.aer[1], atB(q))[ach], P.blend).sub(aFloor).div(1 - aFloor), 0, 1) : float(0));
    // (o.bubbles.radiusChannel: the aeration as the bubbles scatter it, each frame's times its own radius factor (the
    // reference radius over the cell's own, in that channel over radiusScale), then blended: so b = 1.5 alpha / r32 of the
    // cell's own bubbles; without it, the aeration as it is)
    const aerOf = t => clamp(t[ach].sub(aFloor).div(1 - aFloor), 0, 1), scatOf = t => aerOf(t).mul(t[rch].mul(rScale));
    const scat = rch ? q => mix(scatOf(tap(F.aer[0], atA(q))), scatOf(tap(F.aer[1], atB(q))), P.blend) : aer;
    return {
      // the field at a point of the box's frame: each frame carried along its own velocity to the time drawn, then blended
      sdf: q => {
        if (!F.vel) return fast(q);
        const qa = atA(q), qb = atB(q), mA = carry(0, qa).mul(P.tauA), mB = carry(1, qb).mul(P.tauB);
        return mix(tap(F.sdf[0], qa.sub(keepX(mA))).x, tap(F.sdf[1], qb.add(keepX(mB))).x, P.blend).mul(U.sdfScale);
      },
      // (something worked out of one stored frame's distance alone, g(q, distance of a place in that frame), and only then blended between the two. What goes by the field's
      // curvature must be: two frames blended half and half are smoother than either, so it would come and go with every stored frame)
      each: g => q => mix(g(q, p => tap(F.sdf[0], atA(p)).x.mul(U.sdfScale)), g(q, p => tap(F.sdf[1], atB(p)).x.mul(U.sdfScale)), P.blend),
      // the field read without carrying the frames along their velocities (two reads, not four): for everything but the
      // eye's own ray near the surface (the normals, the paths inside the water, toward the sun and the sky), where a
      // frame's displacement over the time between frames (a few centimetres to a decimetre) changes nothing that shows
      fast,
      aer,
      scat,
      // (the distance and the aeration as the bubbles scatter it: what the paths through the water add up)
      both: q => {
        if (!shared) return vec2(fast(q), scat(q));
        const a = tap(F.sdf[0], atA(q)), b = tap(F.sdf[1], atB(q)), m = mix(a, b, P.blend);
        return vec2(m.x.mul(U.sdfScale), rch ? mix(scatOf(a), scatOf(b), P.blend) : clamp(m[ach].sub(aFloor).div(1 - aFloor), 0, 1));
      },
      // (o.riseChannel: fast, aer and d(distance)/dy in the same two reads: riseOf's texels, as fast's own differences a voxel each way)
      rise: q => { const m = mix(tap(F.sdf[0], atA(q)), tap(F.sdf[1], atB(q)), P.blend); return vec3(m.x.mul(U.sdfScale), clamp(m[ach].sub(aFloor).div(1 - aFloor), 0, 1), m[RC].mul(U.sdfScale).div(voxel)); },
      vel: q => (F.vel ? mix(tap(F.vel[0], atA(q)).xyz, tap(F.vel[1], atB(q)).xyz, P.blend) : vec3(0)),
      // (o.velocityBlocks: the velocity read straight between the blocks' middles: xyz times w, and w the share of the blocks about that hold one)
      flow: q => (F.vel ? mix(tap(F.vel[0], unstep(atA(q))), tap(F.vel[1], unstep(atB(q))), P.blend) : vec4(0)),
    };
  };
  const zero = float(0);
  const base = pairReader({ blend: U.blend, tauA: U.tauA, tauB: U.tauB, sA: o.peel ? U.peelA : zero, sB: o.peel ? U.peelB : zero });
  // o.inset: a second pair of frames from the same textures (a finer run of a part of the box: a tube's 1/30 s frames
  // about its peel, beside a whole box's 1/10 s), each frame's region at o.inset.at m along the textures' x and covering
  // the box's x from that frame's x0 (setFrames' inset.x0A, x0B) for o.inset.width m; drawn where both frames cover the
  // point, faded in from the base over o.inset.feather m inside that window's edges (so the two agree at the base's own
  // times and no seam shows between them)
  const R0 = o.inset?.at ?? 0, feather = o.inset?.feather ?? 2.4;
  const inset = o.inset ? pairReader({ blend: U.inBlend, tauA: U.inTauA, tauB: U.inTauB, sA: (o.peel ? U.inPeelA : zero).add(U.inX0A).sub(R0), sB: (o.peel ? U.inPeelB : zero).sub(U.inX0B).add(R0) }) : null;
  const insetW = q => U.inOn.mul(smoothstep(U.inLo, U.inLo.add(feather), q.x)).mul(float(1).sub(smoothstep(U.inHi.sub(feather), U.inHi, q.x)));
  // (the base where the inset's weight is 0, the inset alone where it is 1, each read only where it counts)
  const either = (k, z) => q => {
    if (!inset) return base[k](q);
    return Fn(() => {
      const qv = q.toVar(), w = insetW(qv).toVar(), r = z.toVar();
      If(w.lessThan(1), () => { r.assign(base[k](qv)); });
      If(w.greaterThan(0), () => { r.assign(mix(r, inset[k](qv), w)); });
      return r;
    })();
  };
  const eachOf = g => q => {
    if (!inset) return base.each(g)(q);
    return Fn(() => {
      const qv = q.toVar(), w = insetW(qv).toVar(), r = float(0).toVar();
      If(w.lessThan(1), () => { r.assign(base.each(g)(qv)); });
      If(w.greaterThan(0), () => { r.assign(mix(r, inset.each(g)(qv), w)); });
      return r;
    })();
  };
  const sideOf = q => min(min(q.x, float(sx).sub(q.x)), min(q.z, float(sz).sub(q.z)));
  // (o.host: one owner to every column of water, by its place in plan alone: the page's surface outside the box and
  // `overlap` in from its sides, this water everywhere over the box. In that overlap the two are one surface (the field is
  // the page's height there, the height above it taken as the distance, and runs to the run's own over the next `ramp`),
  // this one fading in over the page's across it; so neither a step nor a hole, whatever the two runs do inside. In time alike, by U.hostW: to JOIN_T this water
  // fades in over the page's surface at its height (the page draws its own over the whole box until then), and from there
  // the field runs to the run's own. A ray that runs out of steps draws the last point it reached, and one that enters just
  // under the surface at the side the surface there: a pixel over the box is never left empty (debug 'owner' shows both))
  const join = o.host ? { overlap: o.host.overlap ?? 1, ramp: o.host.ramp ?? 4 } : null;
  const easeW = q => smoothstep(JOIN_T, 1, U.hostW).mul(smoothstep(join.overlap, join.overlap + join.ramp, sideOf(q)));
  const hostD = q => { const pw = toWorld(q); return pw.y.sub(o.host.height(pw.xz)).clamp(-8, 8); };
  const eased = (f, vec) => (!join ? f : q => Fn(() => {
    const qv = q.toVar(), r = f(qv).toVar(), w = easeW(qv).toVar();
    If(w.lessThan(0.999), () => { if (vec) r.assign(vec2(mix(hostD(qv), r.x, w), r.y)); else r.assign(mix(hostD(qv), r, w)); });
    return r;
  })());
  const sdfAt = eased(either('sdf', float(0))), fastAt = eased(either('fast', float(0))), aerAt = either('aer', float(0)), scatAt = rch ? either('scat', float(0)) : aerAt, bothAt = eased(either('both', vec2(0)), true), velAt = either('vel', vec3(0)), flowAt = either('flow', vec4(0));
  // (the water's velocity for what it carries on the surface, m/s in the box's frame, the blocks that hold none left out where o.velocityBlocks says w tells;
  // and how fast it tears what lies on it: the size of its gradient, 1/s, over a block)
  const flowOf = q => { if (!VB) return velAt(q); const v = flowAt(q); return v.xyz.div(max(v.w, 0.05)); };
  const tearAt = q => { const h = VB ? VB / 2 : voxel * 2; let g = float(0); for (const e of [vec3(h, 0, 0), vec3(0, h, 0), vec3(0, 0, h)]) { const d = flowOf(q.add(e)).sub(flowOf(q.sub(e))).div(2 * h).toVar(); g = g.add(dot(d, d)); } return sqrt(g); };
  // (o.chopDisplace (opt-in, with o.chop): the surface moved by the page's wind sea as the page moves its own: the same
  // cascades' vertical displacement h at the point, the distance taken as d - A h n_y (n_y the field's vertical slope,
  // dd/dy, a voxel each way), read only within the band. A, how much of the wind sea a surface carries: all of it on a
  // surface within about 30 degrees of level, none past about 60 or under an overhang (smoothstep of n_y from 0.5 to 0.85),
  // and fading under aeration as the page's own sea does under foam (1 - smoothstep(0.2, 0.9, aeration)): chosen, as the
  // page's; h held within 0.45 of the band so the displaced surface stays inside it)
  const liftAt = o.chop && o.chopDisplace ? (q, air, ny) => {
    const pw = toWorld(q), h = o.chop.tsl.displacement(pw.xz).y.clamp(-band * 0.45, band * 0.45), A = smoothstep(0.5, 0.85, ny).mul(float(1).sub(smoothstep(0.2, 0.9, air)));
    // (o.host: the page's height the field is eased from carries the chop already: this one's by the run's share alone)
    return h.mul(join ? A.mul(easeW(q)) : A).mul(ny);
  } : null;
  // (o.riseChannel: the slope and the air as read with the distance (riseAt), the page's height eased in with its own slope, 1; the waves read
  // only where the slope lets any through)
  const riseAt = RC ? (f => (!join ? f : q => Fn(() => { const qv = q.toVar(), r = f(qv).toVar(), w = easeW(qv).toVar(); If(w.lessThan(0.999), () => { r.assign(vec3(mix(hostD(qv), r.x, w), r.y, mix(float(1), r.z, w))); }); return r; })()))(either('rise', vec3(0))) : null;
  const liftOff = RC ? (q, d, a) => { const r = d.toVar(); If(abs(r).lessThan(band).and(a.z.greaterThan(0.5)), () => { r.subAssign(liftAt(q, a.y, a.z)); }); return r; } : null;
  const chopD = !liftAt ? null : RC ? (q, d) => Fn(() => liftOff(q, d, riseAt(q).toVar()))() : (q, d) => Fn(() => {
    const r = d.toVar();
    If(abs(r).lessThan(band), () => {
      const ny = fastAt(q.add(vec3(0, voxel, 0))).sub(fastAt(q.sub(vec3(0, voxel, 0)))).div(2 * voxel);
      r.assign(r.sub(liftAt(q, aerAt(q), ny)));
    });
    return r;
  })();
  // the coarse field: a safe step where the fine one is clamped (outside the box: a step to the box); less the most any
  // frame is moved along x (U.coarseMargin, m: the peel's), its kept bricks being where its own frame has them
  // (o.coarseCell, m: the coarse field's cells from the box's corner, its texture's size in them; else it spans the box)
  const coarseSpan = o.coarse && o.coarseCell ? vec3(o.coarse.image.width * o.coarseCell, o.coarse.image.height * o.coarseCell, o.coarse.image.depth * o.coarseCell) : size;
  // (o.coarseTops: the field has four more layers of cells over the box's own: a place a hair under the box's top must not read them)
  const TP = o.coarse && o.coarseCell && o.coarseTops ? o.coarseTops : null, coarseQ = q => (TP ? vec3(q.x, min(q.y, TP.layer * o.coarseCell - 0.01), q.z) : q).div(coarseSpan);
  const coarseAt = q => (o.coarse ? max(texture3D(o.coarse, coarseQ(q), 0).x.sub(U.coarseMargin), 0) : float(band));
  // (o.coarseTop: the coarse field's second channel holds, per cell, the top of the water (m, the box's y) over its column
  // and the eight about it: a ray in the air above that (and the band over it, for a frame carried up) clears all of it for
  // a cell's width across, so a ray grazing the
  // water from far off steps a cell at a time over it, not the narrow band's few decimetres (a long look along a box at a
  // low angle ran out of steps and drew nothing))
  const coarseCell = o.coarseCell ?? 0;
  // (eased from the page's surface, the top is the higher of the run's and the page's surface's, the chop's
  // reach (0.45 band) over it)
  const grazeStep = (q, rd, eased = false) => {
    const top0 = texture3D(o.coarse, coarseQ(q), 0).y, top = eased ? max(top0, o.host.height(toWorld(q).xz).sub(U.origin.y).add(band * 0.45)) : top0;
    const h = q.y.sub(top).sub(band), across = max(float(coarseCell).sub(U.coarseMargin), 0).div(max(length(rd.xz), 1e-3));
    return select(h.greaterThan(0), min(across, select(rd.y.lessThan(-1e-4), h.div(rd.y.negate()), across)), float(0));
  };
  // (o.coarseTops: { layer, reach: [near, far] (m) }: how high the water stands, to the voxel and by columns of half a cell, not by whole cells: two
  // heights a column, over all water within `near` and within `far` of it, whose shell of half the band is under them (columns with the
  // cell's even or odd half in x and z in the layers layer + x + 2 z). A ray over such a height meets nothing until it is down to it or
  // that far across, less what the frames are moved along x and the straight line between two voxels. By whole cells a ray skimming
  // the water within a cell's height of it went on by the narrow band's half metre. With o.host the far one no farther than to the strip
  // along the sides where the field is eased from the page's surface; the near one there too, over the higher of the run's and the page's
  // (its height at the place, and the wind's waves' reach over it), as grazeStep takes it)
  const overTops = (q, rd) => Fn(() => {
    // (a ray just coming in may stand a hair before the first column: held to it, or it read another layer)
    const half = coarseCell / 2, nx = o.coarse.image.width, nz = o.coarse.image.depth, cx = int(floor(q.x.div(half))).clamp(0, nx * 2 - 1), cz = int(floor(q.z.div(half))).clamp(0, nz * 2 - 1);
    const at = ivec3(cx.div(2).clamp(0, nx - 1), int(TP.layer).add(cx.mod(2)).add(cz.mod(2).mul(2)), cz.div(2).clamp(0, nz - 1));
    const T = texture3D(o.coarse).load(at).xy, flat = max(length(rd.xz), 1e-3), side = join ? sideOf(q).sub(join.overlap + join.ramp).toVar() : null, low = T.x.toVar();
    if (join) If(side.lessThan(TP.reach[0]).or(U.hostW.lessThan(1)), () => { low.assign(max(low, o.host.height(toWorld(q).xz).sub(U.origin.y).add(band * 0.45))); });
    const step = (top, reach, most) => { const w = max(float(reach - voxel).sub(U.coarseMargin), 0), h = q.y.sub(top), across = (most ? min(w, most) : w).div(flat); return select(h.greaterThan(0), min(across, select(rd.y.lessThan(-1e-4), h.div(rd.y.negate()), across)), float(0)); };
    return max(step(low, TP.reach[0]), step(T.y, TP.reach[1], join ? select(U.hostW.lessThan(1), float(0), max(side, 0)) : null));
  })();
  const inside = q => q.x.greaterThan(0).and(q.y.greaterThan(0)).and(q.z.greaterThan(0)).and(q.x.lessThan(sx)).and(q.y.lessThan(sy)).and(q.z.lessThan(sz));
  // the field's gradient (central differences a voxel apart): the surface's normal, in the box's frame
  const gradAt = q0 => {
    const h = voxel * (o.normalStencil ?? 1.5);
    // (o.host: taken no nearer the box's sides than its own reach: past them there is no field, and a normal differenced
    // across the side turned every which way, a dotted line of glints)
    const q = join ? vec3(q0.x.clamp(h * 1.5, sx - h * 1.5), q0.y, q0.z.clamp(h * 1.5, sz - h * 1.5)) : q0;
    if (!o.thinNormal) return normalize(vec3(fastAt(q.add(vec3(h, 0, 0))).sub(fastAt(q.sub(vec3(h, 0, 0)))), fastAt(q.add(vec3(0, h, 0))).sub(fastAt(q.sub(vec3(0, h, 0)))), fastAt(q.add(vec3(0, 0, h))).sub(fastAt(q.sub(vec3(0, 0, h))))).add(vec3(0, 1e-6, 0)));
    // (o.thinNormal (opt-in): in a sheet thinner than the difference is long, a sample on the inner side lies past the sheet's other face, and
    // the normal turned by 25 degrees on the near face and by 45 to 65 on the far one (half of the places of a lip 0.3 to 0.5 m thick): most
    // looks into it were then turned back inside, and it was drawn black. No point in a sheet is deeper than half its thickness, so the
    // deepest of the six samples tells: under a third of h the difference is taken over half a voxel instead, over half of h as it was)
    const diff = k => { const p = e => fastAt(q.add(e.mul(k))), m = e => fastAt(q.sub(e.mul(k))), X = vec3(1, 0, 0), Y = vec3(0, 1, 0), Z = vec3(0, 0, 1), a = vec3(p(X), p(Y), p(Z)).toVar(), b = vec3(m(X), m(Y), m(Z)).toVar(); return { g: normalize(a.sub(b).add(vec3(0, 1e-6, 0))), deep: min(min(min(a.x, a.y), a.z), min(min(b.x, b.y), b.z)).negate() }; };
    return Fn(() => {
      const w = diff(h), g = w.g.toVar(), k = smoothstep(h / 3, h / 2, w.deep).toVar();
      If(k.lessThan(1), () => { g.assign(normalize(mix(diff(voxel * 0.5).g, g, k))); });
      return g;
    })();
  };
  // the shading normal, its slope along the surface taken over normalBlur m each way (differences of the field at points
  // in the fine normal's tangent plane, so a thin lip's two sides are never mixed); where a point falls near the band's
  // clamp (the surface curls away within that reach) the fine normal is kept
  // (o.normalBlurAngle (opt-in, rad): the blur's reach derived from the field's own resolution rather than chosen by eye:
  // a distance stored in steps of q = band / 127 (eight bits over the band) gives a slope error of about q / L over a
  // difference L, so L = q / angle keeps the normal within that angle; and at least three voxels, over which the trilinear
  // field's slope kinks at each voxel's faces average out. The rings a sharper normal drew on a face (each step of the
  // stored distance) were the field's, not the water's)
  const blurR = o.normalBlurAngle ? Math.max(o.normalBlur ?? 0, 3 * voxel, (band / 127) / o.normalBlurAngle) : (o.normalBlur ?? 0);
  // (o.normalBlurFootprint (opt-in, k): the reach grown to k times the pixel's footprint on the surface where that is the
  // larger (at most 4 m), so where a pixel spans several voxels (a low look along the water) the field's voxel-by-voxel
  // facets are averaged as a pixel would, not drawn as terraces of light and dark)
  const shadeNormal = (q, n0, fp = null) => {
    if (!blurR) return n0;
    const R = o.normalBlurFootprint && fp ? max(float(blurR), fp.mul(o.normalBlurFootprint)).min(4) : float(blurR);
    const a = select(abs(n0.y).lessThan(0.9), vec3(0, 1, 0), vec3(1, 0, 0)), t1 = normalize(cross(n0, a)), t2 = cross(n0, t1);
    const d1p = fastAt(q.add(t1.mul(R))), d1m = fastAt(q.sub(t1.mul(R))), d2p = fastAt(q.add(t2.mul(R))), d2m = fastAt(q.sub(t2.mul(R)));
    const ok = max(max(abs(d1p), abs(d1m)), max(abs(d2p), abs(d2m))).lessThan(band * 0.85);
    const nB = normalize(n0.add(t1.mul(d1p.sub(d1m).div(R.mul(2)))).add(t2.mul(d2p.sub(d2m).div(R.mul(2)))));
    return select(ok, nB, n0);
  };
  // the step a march may take from q, the field's value there being d: the fine distance near the band, the coarse one
  // beyond it (both conservative), never less than a twentieth of a voxel
  // (while eased from the page's surface, the coarse field's step, the distance to the run's own water, may be
  // longer than to the eased surface: there the step is held to that distance too, or a ray near the box's side could step
  // past the surface and out of the box, a sliver of nothing along the side)
  const stepFrom0 = (q, d) => select(abs(d).lessThan(band * 0.9), abs(d).mul(0.85), max(coarseAt(q), float(band * 0.85))).max(voxel * 0.05);
  const stepFrom = join ? (q, d) => select(easeW(q).lessThan(0.999), min(stepFrom0(q, d), abs(d).mul(0.85).max(voxel * 0.05)), stepFrom0(q, d)) : stepFrom0;
  // how much water a ray from q (box frame, just off a surface) crosses before it leaves the box or goes `far` metres: the
  // light that reaches a point of the tube along it is dimmed by e^(-c L) (the lip overhead lets the sky's light through,
  // tinted; the wave's body does not)
  // (in n looks at the field. By the distance alone a ray that comes near the water creeps, each step 0.85 of what is left, and so does one along a face and
  // one that leaves the surface at a slant: the n were used up before the water, what stood behind it counted as air, and the sun shone through the whole
  // wave. So a step is at least what brings the ray to its end, `far` or the box's side, in the steps left, each longer than the last by the same ratio;
  // but coming down on a surface it goes no farther than a voxel past where it should meet it, by how much nearer the last step brought it, or a
  // lip thinner than the step were stepped over. A stretch counts by the share of it in the water, the distance taken straight between its ends, the
  // first from the surface the ray starts on. o.evenWays false: as it was, a step begun in the water counted whole)
  // (the looks each ray of a place on the surface takes: 34 in all, where the old steps had 40. Against a march by 5 cm steps, on some 18 000 places of a recorded barrel, the share let
  // through is off by 0.005, 0.003 and 0.005 a ray in the mean, and by 0.010 at most in a picture's mean; with 16, 16 and 8 by 0.002, 0.002 and 0.021. The way up through a lip needs the
  // most: a sheet of water 0.8 m thick anywhere over a place is 0.06 off in the mean with 14, 0.10 with 12, 0.21 with 8)
  const LOOKS = o.evenWays === false ? { mirrored: 16, sun: 16, sky: 8 } : { mirrored: 10, sun: 10, sky: 14 };
  const wayOut0 = (q, r) => { const e = (x, d, S) => select(d.greaterThan(0), float(S).sub(x), x).div(max(abs(d), 1e-6)); return min(e(q.x, r.x, sx), min(e(q.y, r.y, sy), e(q.z, r.z, sz))); };
  // -> vec2: the metres of water, and the cosine at which the ray first meets it (what the last step brought it nearer over the step's length: the field is a distance; 1 where it meets none)
  // (where a ray starts and which way it goes are worked out before the loop: a node first asked for inside a loop is written there, with all it hangs on, and the drawn normal behind a mirrored ray, noise
  // and all, was worked out again at every look: a third of the picture's whole time)
  const byDistance = (q0, dir, n = 24, far = 18) => Fn(() => {
    const p = vec3(q0).toVar(), r = vec3(dir).toVar(), t = float(voxel * 2).toVar(), L = float(0).toVar();
    Loop(n, () => {
      const q = p.add(r.mul(t)), d = fastAt(q), st = stepFrom(q, d);
      If(inside(q).not().or(t.greaterThan(far)), () => { Break(); });
      If(d.lessThan(0), () => { L.addAssign(st); });
      t.addAssign(st);
    });
    return vec2(L, 1);
  })();
  const wayThrough = o.evenWays === false ? byDistance : (q0, dir, n = 24, far = 18) => Fn(() => {
    const p = vec3(q0).toVar(), r = vec3(dir).toVar(), end = clamp(wayOut0(p, r).sub(0.01), voxel * 2, far).toVar();
    const t = float(0).toVar(), st = float(voxel * 2).toVar(), was = float(0).toVar(), L = float(0).toVar(), meets = float(-1).toVar();
    Loop(n, ({ i }) => {
      t.addAssign(st);
      const q = p.add(r.mul(t)).toVar();
      If(inside(q).not(), () => { Break(); });
      const d = fastAt(q).toVar(), lo = min(was, d), hi = max(was, d), near = was.sub(d).div(st).toVar();
      // (from beyond the band, or to beyond it, the field says no more than `at least so steeply`: then taken as 60 degrees off the surface's normal at the most)
      If(meets.lessThan(0).and(was.greaterThanEqual(0)).and(d.lessThan(0)), () => { meets.assign(select(max(was, d.negate()).greaterThan(band * 0.9), max(near, 0.5), near)); });
      L.addAssign(st.mul(clamp(lo.negate().div(max(hi.sub(lo), 1e-6)), 0, 1)));
      If(t.greaterThan(end.mul(0.999)), () => { Break(); });
      const least = t.mul(pow(end.div(t), float(1).div(max(float(n - 1).sub(float(i)), 1))).sub(1)).toVar();
      If(d.greaterThan(0).and(d.lessThan(band * 0.9)).and(near.greaterThan(0.05)), () => { least.assign(min(least, d.div(near).add(voxel))); });
      st.assign(max(stepFrom(q, d), least));
      was.assign(d);
    });
    return vec2(L, select(meets.lessThan(0), float(1), meets));
  })();
  const waterAlong = (...a) => wayThrough(...a).x, facetMirror = !!o.facetMirror;
  // ---- the light in the water (o.light, opt-in: { cell (m, 1), cellY (0.75) }): how much of the sun and the sky reaches each point
  // of the box, once a frame into a coarse volume (light(renderer)), read all along the eye's path through the water. The sun: from a
  // point in the water back along its refracted beam (bent first as at a level surface, then as at the surface that beam
  // came in by) to the surface, and on toward the sun through whatever water stands there (a lip, the wave's body); from a
  // point in the air straight to it. Kept: the metres of water on the way; the bubbles' transport depth on it (1 - g = 0.15 of their
  // optical depth) with what the surface let in (Fresnel's transmission and the beam's narrowing, cos_i / cos_t), as one
  // depth; the sky's mean path, up and at three slants 35 degrees off (inside the 48 degrees the sky is squeezed into), as
  // the length whose loss is their mean loss at 0.2/m; the sine of the beam's elevation in the water. Without it the sun's
  // path was taken at the front surface's own facet: one facet lit its whole column and the next, turned off a low sun,
  // left it black, and bubbles behind clear water were lit as though at the front
  const LV = o.light ? (() => {
    const cx = o.light.cell ?? 1, cy = o.light.cellY ?? 0.75, dim = [Math.ceil(sx / cx), Math.ceil(sy / cy), Math.ceil(sz / cx)], n = dim[0] * dim[1] * dim[2];
    const tex = new THREE.Storage3DTexture(...dim); tex.format = THREE.RGBAFormat; tex.type = THREE.HalfFloatType; tex.minFilter = tex.magFilter = THREE.LinearFilter; tex.generateMipmaps = false;
    const KS = 0.2, sunB = () => dirToBox(normalize(env.sunDir));
    // (water and bubbles from q along dir until out of the box, `far` metres on, or, stop: the surface; t: how far it went)
    const along = (q0, dir, steps2, far, stop) => {
      const t = float(voxel * 0.5).toVar(), L = float(0).toVar(), b = float(0).toVar(), out = float(0).toVar();
      Loop(steps2, () => {
        const q = q0.add(dir.mul(t)), da = bothAt(q), st = stepFrom(q, da.x).max(voxel);
        If(inside(q).not(), () => {
          // (out through the box's side under the page's surface: on through the water round the box to that surface)
          if (o.host) If(stop, () => { const pw = toWorld(q), up = max(o.host.height(pw.xz).sub(pw.y), 0).div(max(dir.y, 0.05)); L.addAssign(min(up, far)); out.assign(1); });
          Break();
        });
        If(t.greaterThan(far), () => { Break(); });
        If(da.x.lessThan(0), () => { L.addAssign(st); b.addAssign(da.y.mul(st)); }).ElseIf(stop, () => { out.assign(1); Break(); });
        t.addAssign(st);
      });
      return { t, L, b, out };
    };
    const pass = Fn(() => {
      const i = int(instanceIndex), X = i.mod(dim[0]), Y = i.div(dim[0]).mod(dim[1]), Z = i.div(dim[0] * dim[1]);
      const q = vec3(float(X).add(0.5).mul(sx / dim[0]), float(Y).add(0.5).mul(sy / dim[1]), float(Z).add(0.5).mul(sz / dim[2])), res = vec4(0, 0, 0, sunB().y).toVar();
      const d = bothAt(q).x.toVar();
      // (only within a cell or two of the water: nothing reads the rest)
      If(d.lessThan(band * 0.9).or(coarseAt(q).lessThan(1.5 * cx)), () => {
        const sd = sunB(), beam = sd.toVar(), from = q.toVar(), L = float(0).toVar(), tau = float(0).toVar();
        If(d.lessThan(0), () => {
          // (two beams tried, one bent as at a level surface, one straight toward the sun (a wave's back facing it, a lip): each
          // bent again as at the surface it met, and the one that brings more light kept)
          const best = float(-1).toVar();
          for (const first of [refract(sd.negate(), vec3(0, 1, 0), 1 / ior).negate(), sd]) {
            const dirB = first.toVar(), a = along(q, dirB, 24, 30, bool(true)), n0 = gradAt(q.add(dirB.mul(a.t))), ci = dot(n0, sd);
            If(a.out.greaterThan(0.5).and(ci.greaterThan(0.05)), () => { dirB.assign(refract(sd.negate(), n0, 1 / ior).negate()); });
            const e = along(q, dirB, 24, 30, bool(true)), n1 = gradAt(q.add(dirB.mul(e.t))), c1 = max(dot(n1, sd), 0.05), ct = max(dot(n1, dirB), 0.05);
            const tE = e.b.mul(U.bubbleScatter).mul(0.15).add(log(clamp(c1.div(ct).mul(float(1).sub(fresnel(c1, ior))), 1e-3, 1)).negate()), got = e.out.mul(exp(e.L.mul(KS).add(tE).negate()));
            If(got.greaterThan(best), () => { best.assign(got); beam.assign(dirB); L.assign(e.L); tau.assign(select(e.out.greaterThan(0.5), tE, float(30))); from.assign(q.add(dirB.mul(e.t.add(voxel)))); });
          }
        });
        const f = along(from, sd, 12, 24, bool(false));
        L.addAssign(f.L); tau.addAssign(f.b.mul(U.bubbleScatter).mul(0.15));
        const h = normalize(vec3(sd.x, 0, sd.z)), sn = Math.sin(35 * Math.PI / 180), cs = Math.cos(35 * Math.PI / 180);
        let T = float(0);
        for (const dir of [vec3(0, 1, 0), ...[0, 2 * Math.PI / 3, 4 * Math.PI / 3].map(a => vec3(h.x.mul(Math.cos(a)).sub(h.z.mul(Math.sin(a))).mul(sn), cs, h.x.mul(Math.sin(a)).add(h.z.mul(Math.cos(a))).mul(sn)))]) {
          const g = along(q, dir, 8, 20, bool(false)); T = T.add(exp(g.L.mul(KS).add(g.b.mul(U.bubbleScatter).mul(0.15)).negate()));
        }
        res.assign(vec4(min(L, 60), min(tau, 30), log(max(T.mul(0.25), 1e-5)).div(-KS), beam.y));
      });
      textureStore(tex, uvec3(X, Y, Z), res).toWriteOnly();
    })().compute(n);
    return { tex, pass, dim, cell: cx, at: q => texture3D(tex, q.div(size), 0) };
  })() : null;
  // (a point's screen position and view depth, for the depth buffer's tests)
  const project = pw => { const v4 = cameraViewMatrix.mul(vec4(pw, 1)), c = cameraProjectionMatrix.mul(v4), n = c.xy.div(c.w); return vec3(n.x.mul(0.5).add(0.5), n.y.mul(-0.5).add(0.5), v4.z); };
  // (the frame behind the water: the scene's colour and its view depth at a screen point, from the frame being drawn, or
  // from o.scene's own when the water is drawn in a pass of its own (at a lower resolution, say) after the scene's)
  const sceneColor = uv => (o.scene?.color ? o.scene.color(uv) : viewportSharedTexture(uv).rgb);
  const sceneZAt = uv => (o.scene?.viewZ ? o.scene.viewZ(uv) : sceneViewZ(uv));
  // (a thing found by its depth has the colour of the very texel that depth came from (o.scene.texel(uv) -> its middle). Read between the texels, as the rest of the
  // frame is, its edge took in what lies behind it: before a low sun's sky, a hundred times as bright as the thing, pale dots stood along it)
  const thingColor = uv => sceneColor(o.scene?.texel ? o.scene.texel(uv) : uv);
  const onScreen = s => s.x.greaterThan(0).and(s.x.lessThan(1)).and(s.y.greaterThan(0)).and(s.y.lessThan(1));
  // (behind an opaque surface the depth buffer holds: the point's view z beyond the scene's there, by less than 1.5 m: a
  // thin object passed behind does not count)
  const behindAny = pw => { const s = project(pw), sz2 = sceneZAt(s.xy); return onScreen(s).and(s.z.lessThan(sz2)).and(s.z.greaterThan(sz2.sub(1.5))); };
  // (o.host: not the page's own water: the point behind is on its surface, where that is drawn. Seen through this water in
  // the overlap, where the two are one, it was taken for the sea floor a centimetre down: the page's shaded surface, its
  // reflections and all, under this one's own, a pale line round the box)
  // (to 0.3 m past the overlap: the frame's depth read across the page's edge there, chosen)
  const onPage = p => abs(p.y.sub(o.host.height(p.xz))).lessThan(0.3).and(sideOf(toBox(p)).lessThan(join.overlap + 0.3).or(U.hostW.lessThan(JOIN_T)));
  // (inWater: for a ray under way in the water, the thing there must stand in the water itself: one in the air before the wave, a rider
  // before the wall, hides points of the water by less than that too, and was drawn into it as a ghost beside himself.
  // enters: the view depth of the place the look went into the water at, or null: a thing that stands nearer than that was passed on the way there and lies behind no part of the ray: a board's rail, half in the water,
  // was drawn once more into the wall of the hollow it runs in. lowered(X, d): o.press: takes the thing's place X, d over the run's surface, for what it is over the pressed one)
  const behindScene = (pw, inWater = false, enters = null, lowered = null) => Fn(() => {
    const hit = behindAny(pw).toVar(); if (enters) hit.assign(hit.and(sceneZAt(project(pw).xy).lessThan(enters.add(0.02))));
    if (join || inWater) If(hit, () => {
      const s = project(pw), X = cameraPosition.add(pw.sub(cameraPosition).mul(sceneZAt(s.xy).div(s.z))).toVar();
      if (join) hit.assign(onPage(X).not());
      // (o.press: what lies in the hollow stands in the air there, not in the water the run has in that place)
      if (inWater) { const q = toBox(X), dX = lowered ? fastAt(q).toVar() : fastAt(q); if (lowered) lowered(X, dX); hit.assign(hit.and(inside(q).not().or(dX.lessThan(voxel * 0.04)))); }
    });
    return hit;
  })();

  // (o.ocean (opt-in): { medium, weight: (pWorld) -> TSL 0..1 }: the water's optics blended from medium's to the ocean
  // medium's by weight at each ray's hit (and at the camera, for a camera in the water), and what the water carries
  // (turbid) faded out with it, as a page's own surface blends its waters by depth: a box that reaches past a reef into
  // deep water then takes the open sea's colour there, not the reef's. The optics below are rebound per pixel by setOptics.)
  // (o.ocean.mid (opt-in): { medium, weight }: a water between the two, blended in first by its own weight: the water a
  // breaking wave lifts sand into over a ledge giving way, where deeper, to the clear reef water about it, then to the sea)
  const optReef = seaOptics(medium), optOcean = o.ocean ? seaOptics(o.ocean.medium) : null, optMid = o.ocean?.mid ? seaOptics(o.ocean.mid.medium) : null;
  let opt = optReef, ext = opt.extinction, scat = opt.scatter, TURB = U.turbid;
  const setOptics = p => {
    if (!o.ocean) return;
    const w = clamp(o.ocean.weight(p), 0, 1).toVar(), own = optMid ? mixOptics(optReef, optMid, clamp(o.ocean.mid.weight(p), 0, 1).toVar()) : optReef;
    opt = mixOptics(own, optOcean, w); ext = opt.extinction; scat = opt.scatter; TURB = o.turbidAt ? o.turbidAt(p).max(0) : U.turbid.mul(float(1).sub(w));
  };
  const keepOptics = () => ({ opt, ext, scat, TURB }), putOptics = k => { ({ opt, ext, scat, TURB } = k); };
  // (sunlight on its way in through the water, scattered forward on the way, mostly goes on toward where it was going: over
  // metres the share that arrives is e^(-c' L), c' = a + b (1 - g), the transport extinction of the similarity relation (a
  // forward-peaked phase function's scattering counted at (1 - g) of its rate; g its mean cosine: 0.924 for Petzold's, here
  // also for what the surf carries, 0.85 for the bubbles' lobe), not the beam's a + b, which counts every scattered photon
  // lost: the light through a backlit crest)
  const G_W = PHASE_G;
  const transport = (turbid, bub) => opt.absorption.add(scat.add(vec3(turbid)).mul(1 - G_W)).add(vec3(bub.mul(1 - 0.85)));
  // (the slopes too small for the field: all of Cox-Munk's for the wind, since a breaker's run carries its own shape and none
  // of the wind's sea (the page's grid draws that sea's long waves and leaves it the rest; here there are none to leave))
  // (with o.chop, the page's wind sea (daedala/solvers/windwaves) drawn on this surface too, as the page draws it on its own:
  // its cascades' slopes where a pixel resolves them, and Cox-Munk's less what they carry left to the unresolved slopes)
  const slopes = slopeAccount(env, o.chop ?? null), cm = slopes.measured, chopAll = [slopes.drawn.up, slopes.drawn.cross], variance = vec2(slopes.rest.up, slopes.rest.cross);
  // (a pixel's footprint on the surface at distance t, seen at cosine mu: the camera's angle per pixel times t, over mu)
  const pixelAngle = Fn(() => float(2).div(cameraProjectionMatrix.element(1).y.mul(screenSize.y)))();
  const steps = o.steps ?? 160, inSteps = o.inSteps ?? 64;
  const sunBox = () => dirToBox(normalize(env.sunDir));

  // the sky or the frame seen along a ray leaving the water at a world point
  // (above the horizon the sky; below it the sea's own surface seen at a grazing angle: its reflection of the sky near the
  // horizon at Fresnel's grazing reflectance and its deep colour, blended over the first few degrees so nothing switches)
  const beyond = (pw, dw) => {
    const sky = env.sky(normalize(vec3(dw.x, max(dw.y, 0.01), dw.z)));
    // (o.lobe: that sea as the page draws its own, by the slopes one sees of it)
    if (o.lobe) {
      const c = vec3(sky).toVar(); If(dw.y.lessThan(0.01), () => {
        const far = skyReflection({ normal: vec3(0, 1, 0), view: normalize(vec3(dw.x, min(dw.y, -0.02), dw.z)).negate(), sky: env.sky, wind: env.wind?.dir ?? vec2(1, 0), variance: vec2(cm.up, cm.cross), ior, taps: 1, envMap: env.envMap ?? null, lobe: true });
        c.assign(mix(c, far.color.add(opt.rrs.mul(env.ambient.add(env.sunColor.mul(max(env.sunDir.y, 0)))).mul(float(1).sub(far.fresnel))), smoothstep(-0.01, 0.06, dw.y.negate())));
      }); return c;
    }
    const g = clamp(dw.y.negate(), 0, 1), seaR = fresnel(max(g, 0.02), ior);
    const sea = env.sky(normalize(vec3(dw.x, 0.02, dw.z))).mul(seaR).add(opt.rrs.mul(env.ambient.add(env.sunColor.mul(max(env.sunDir.y, 0)))).mul(float(1).sub(seaR)));
    return mix(sky, sea, smoothstep(-0.01, 0.06, g));
  };

  // the surface's small detail: noise laid along the flow, stretched with it and carried by it (two copies half a cycle
  // apart, cross-faded, so it never resets visibly), as a bump on the normal (box frame)
  // (o.detailFootprint (opt-in): each octave of the detail drawn only where a pixel resolves it (its wavelength over the
  // pixel's footprint on the surface, as the chop's cascades are: full above 8 pixels, none below 2), the rest of its slope
  // left to the roughness (detailVariance): drawn at any distance its finer octaves reflected the sky in mirror streaks)
  const DETAIL = [[1.7, 0.6, 0], [5.1, 0.3, 7.3], [14, 0.1, 3.1]];
  const detailW = fp => DETAIL.map(([f]) => (o.detailFootprint && fp ? smoothstep(0.5 / f, 0.12 / f, fp) : float(1)));
  // (the slope variance a faded octave leaves: the noise's gradient variance per axis about 0.4 f^2 of its amplitude squared
  // (chosen, near a gradient noise's), at the detail's strength)
  const detailVariance = fp => { const w = detailW(fp); return DETAIL.reduce((acc, [f, a], k) => acc.add(float(1).sub(w[k]).mul(0.4 * (0.022 * a * f) ** 2)), float(0)).mul(U.detail.mul(U.detail)); };
  const detailNormal = (q, n, vel, fp = null) => {
    const sp = length(vel), dir = select(sp.greaterThan(0.2), vel.div(max(sp, 0.2)), vec3(1, 0, 0));
    const stretch = clamp(sp.mul(0.3), 1, 3);
    const cyc = 1.6, T = U.time.div(cyc), f0 = T.fract(), f1 = T.add(0.5).fract(), w0 = float(1).sub(abs(f0.mul(2).sub(1)));
    const wk = detailW(fp);
    const h = (pp, f) => {
      const a = pp.sub(vel.mul(f.mul(cyc))), along = dot(a, dir), across = a.sub(dir.mul(along));
      const c = across.add(dir.mul(along.div(stretch)));
      return DETAIL.reduce((acc, [fr, am, off], k) => acc.add(mx_noise_float(c.mul(fr).add(off)).mul(am).mul(wk[k])), float(0));
    };
    const H = p2 => h(p2, f0).mul(w0).add(h(p2.add(vec3(13.1, 5.7, 2.3)), f1).mul(float(1).sub(w0)));
    const e = 0.03, h0 = H(q);
    const g = vec3(H(q.add(vec3(e, 0, 0))).sub(h0), H(q.add(vec3(0, e, 0))).sub(h0), H(q.add(vec3(0, 0, e))).sub(h0)).div(e);
    const gt = g.sub(n.mul(dot(n, g)));
    // (faded with distance: past about 25 m its finest octave is under a pixel at 1080p and would alias into streaks)
    const fade = smoothstep(40, 12, length(toBox(cameraPosition).sub(q)));
    return normalize(n.sub(gt.mul(U.detail).mul(0.022).mul(fade)));
  };

  // (a pixel that is only thrown away runs on to the program's end: what follows is worked out for the others alone. o.metOnly false: for all of them, as it was, to measure what that costs)
  const unless = (gone, then) => { if (o.metOnly === false) { If(gone, () => { Discard(); }); then(); } else If(gone, () => { Discard(); }).Else(then); };

  // ---- the march
  // (the pixel's coverage: 1, or less where host.soften blends this water into the page's surface)
  const sdfA = property('float', 'sdfA');
  // (o.startBlocks (opt-in, pixels: 8): one ray for each block of so many pixels a side goes first, down its middle, as far as nothing can be met by
  // any ray of the block, and each pixel's march starts there instead of at the box (start.render(renderer, camera, width, height), once a
  // picture, after setFrames and before the draw, for a target so large). How far that is, is reckoned: at t m from the eye the block's rays lie within
  // t times half its diagonal's angle, r, of the middle one; the waves lift the water by 0.45 of the band at most (liftAt's own limit); the
  // stored distance d rises by at most startSlope a metre (2.8: over all 1,107 stored frames of two breaking waves, smoothed as they are drawn, no
  // place rises faster than 2.77, and frames blended rise no faster than the faster one). So with nothing nearer than (d - half the band) / startSlope the ray goes on by
  // that less r, and stops where that is nothing. An overhanging lip needs no more: the distance is to all of the water about the ray, over it too.
  // (Half the band, not the waves' 0.45 alone: under that the frames are carried along their velocities, which may bring the water nearer by more.)
  // Where a second pair of frames or the page's height is eased in, across a share that changes with the place, d itself may rise faster than any of
  // them: there the least of them is taken (nearOf), which the eased one is never under; the page's height over a steep front rises faster still
  // (startPageSlope, 8: chosen; at a million places a time over those two waves the most was 5.6). Over the
  // empty cells of the coarse field and the tops of its columns the steps are the eye's own, for the block's lowest and steepest ray, less r.
  // A block whose middle misses the box starts its pixels at the box, as without it)
  const SB = o.startBlocks ? { n: o.startBlocks, slope: o.startSlope ?? 2.8, page: o.startPageSlope ?? 8, target: new THREE.RenderTarget(1, 1, { type: THREE.FloatType, format: THREE.RedFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false, generateMipmaps: false }) } : null;
  // (the run's distance: the least of the pairs of frames that count at q)
  const nearOf = q => (!inset ? base.fast(q) : Fn(() => { const qv = q.toVar(), w = insetW(qv).toVar(), r = float(1e3).toVar(); If(w.lessThan(1), () => { r.assign(base.fast(qv)); }); If(w.greaterThan(0), () => { r.assign(min(r, inset.fast(qv))); }); return r; })());
  const startAt = SB ? () => { const s = vec2(textureSize(textureLoad(SB.target.texture))).toVar(); return textureLoad(SB.target.texture, ivec2(floor(screenUV.mul(s).clamp(vec2(0), s.sub(1))))).x; } : null;
  if (SB) {
    const far = Fn(() => {
      const ro = toBox(cameraPosition), rd = dirToBox(normalize(positionWorld.sub(cameraPosition))), inv = vec3(1).div(select(abs(rd).lessThan(1e-6), vec3(1e-6), rd));
      const t0 = vec3(0).sub(ro).mul(inv), t1 = size.sub(ro).mul(inv), tn = max(max(min(t0.x, t1.x), min(t0.y, t1.y)), min(t0.z, t1.z)).max(0), tf = min(min(max(t0.x, t1.x), max(t0.y, t1.y)), max(t0.z, t1.z));
      // (from where the first of the block's rays comes into the box, by its corners: past a side seen edge-on they come in metres apart, and what
      // lies between the first and the middle one's is some pixel's to meet. The page's surface goes on there, and the field is eased from it)
      const at = tn.toVar(), C = cameraWorldMatrix.element(0).xyz, D = cameraWorldMatrix.element(1).xyz, E = cameraWorldMatrix.element(2).xyz, M = cameraProjectionMatrix;
      for (const [a, b] of [[-0.55, -0.55], [0.55, -0.55], [-0.55, 0.55], [0.55, 0.55]]) {
        const n = screenUV.add(vec2(a, b).div(screenSize)).mul(vec2(2, -2)).add(vec2(-1, 1)), x = n.x.add(M.element(2).x).div(M.element(0).x), y = n.y.add(M.element(2).y).div(M.element(1).y);
        const c0 = dirToBox(normalize(C.mul(x).add(D.mul(y)).sub(E))), c = select(abs(c0).lessThan(1e-6), vec3(1e-6), c0), u0 = ro.negate().div(c).toVar(), u1 = size.sub(ro).div(c).toVar();
        const n0 = max(max(min(u0.x, u1.x), min(u0.y, u1.y)), min(u0.z, u1.z)).max(0).toVar(), f0 = min(min(max(u0.x, u1.x), max(u0.y, u1.y)), max(u0.z, u1.z));
        at.assign(select(n0.lessThan(f0), min(at, n0), at));
      }
      // (screenSize is this target's: a pixel here is a block; half its diagonal, and a twentieth over for a target that does not divide evenly)
      const wide = pixelAngle.mul(Math.SQRT1_2 * 1.05), t = at.toVar(), clear = band * 0.5;
      Loop(o.startSteps ?? 400, () => {
        const q = ro.add(rd.mul(t)).toVar(), r = t.mul(wide).toVar(), d = nearOf(q).toVar(), st = d.sub(clear).div(SB.slope).toVar();
        // (the coarse field and the tops know the run's water alone: by them no farther than to where the page's height is eased in, or to that height)
        const free = join ? select(easeW(q).lessThan(0.999), hostD(q).sub(clear).div(SB.page), sideOf(q).sub(join.overlap + join.ramp)).toVar() : null;
        if (o.coarse) If(d.greaterThan(band * 0.9), () => {
          const c = coarseAt(q).toVar();
          if (o.coarseTop && coarseCell) { const g = grazeStep(q.sub(vec3(0, r, 0)), vec3(rd.x, rd.y.sub(wide), rd.z)).sub(r); if (join) If(easeW(q).greaterThan(0.999), () => { c.assign(max(c, g)); }); else c.assign(max(c, g)); }
          st.assign(max(st, free ? min(c, free) : c));
        });
        if (free) If(easeW(q).lessThan(0.999), () => { st.assign(min(st, free)); });
        st.subAssign(r);
        If(st.lessThan(voxel * 0.05), () => { Break(); });
        t.addAssign(st);
        If(t.greaterThan(tf), () => { t.assign(tf); Break(); });
      });
      return vec4(t, 0, 0, 1);
    });
    const m = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, depthTest: false, blending: THREE.NoBlending }); m.colorNode = far(); m.fog = false; m.toneMapped = false; SB.mat = m;
  }
  // (press: o.press where this program draws the water it lowers, or null; mine(rdw) -> TSL bool: which looks are this program's to draw, null: all of them; the others are thrown away before anything is
  // worked out for them (inside an If: a pixel that is only thrown away runs on to the program's end))
  const apart = !!o.press?.apart;
  const shadeBy = (press, mine = null) => Fn(() => {
    const ro = toBox(cameraPosition), rdw = normalize(positionWorld.sub(cameraPosition)), rd = dirToBox(rdw);
    const res = vec4(0).toVar(), entryDbg = float(0).toVar(), faded = float(0).toVar();
    const stands = press ? (X, d) => { d.addAssign(press.down(X, d)); } : apart ? (X, d) => { If(U.apart.greaterThan(0.5), () => { d.assign(select(o.press.dry(X), float(band), d)); }); } : null;
    const draw = () => {
    // the box: the ray's entry and exit
    const inv = vec3(1).div(select(abs(rd).lessThan(1e-6), vec3(1e-6), rd));
    const t0 = vec3(0).sub(ro).mul(inv), t1 = size.sub(ro).mul(inv);
    const tn = max(max(min(t0.x, t1.x), min(t0.y, t1.y)), min(t0.z, t1.z)).max(0), tf = min(min(max(t0.x, t1.x), max(t0.y, t1.y)), max(t0.z, t1.z));
    // (the opaque scene at this pixel stops the march)
    const sceneZ = sceneZAt(screenUV), viewFwd = cameraViewMatrix.mul(vec4(rdw, 0)).z, tScene = sceneZ.div(min(viewFwd, -1e-4));
    // (o.host: the march carried on past the frame's depth by as far as a ray falls 30 cm, at most 20 m, so this water lying
    // a little under the page's surface is found and can be laid over it; what is nearer still wins by the depth written)
    const tEnd = join ? min(tf, tScene.add(min(float(0.3).div(max(abs(rdw.y), 0.02)), 20))) : min(tf, tScene);
    const tFirst = SB ? max(tn, startAt()).toVar() : tn, t = tFirst.toVar(), tPrev = tFirst.toVar(), hit = float(0).toVar();
    const aerSum = float(0).toVar();
    If(tn.greaterThanEqual(tEnd), () => { Discard(); });
    setOptics(cameraPosition);
    const camOptics = keepOptics();
    sdfA.assign(1);
    // ---- the camera in the water (a wipeout): the surface seen from below (Snell's window: the sky squeezed into a cone
    // 97 degrees across, dimmer toward its rim as more is reflected; outside it, the water below mirrored), the reef, the
    // bubbles on the way (the field's aeration along the ray, white where dense). The distance's haze and the light shafts
    // are the page's post pass, as for everything else seen under water, by the depth written here.
    const q0 = ro.add(rd.mul(tn)), camIn = inside(q0).and(sdfAt(q0).lessThan(0));
    // (a ray from outside that enters the box already under the water has come down through the water round the box,
    // drawn by its own surface there: the box's face is no surface, so nothing here)
    // (a ray from outside that enters the box already under the water has come down through the water round the box: drawn
    // by the page's own surface there, which then lies in front and hides this. Where the page's surface is lower than this
    // water at the box's side (the two runs not matched there), nothing would: the box's cross-section of the water is
    // drawn instead, as the water's own deep colour at the entry, so no gap opens onto what lies behind)
    const entered = tn.greaterThan(0).and(camIn);
    if (o.debug === 'entry' || o.debug === 'owner') { If(entered, () => { entryDbg.assign(1); }); }
    // (o.host: whether the page's own surface is what this pixel has behind it, where it is drawn: outside the box, within
    // the overlap, or everywhere until this water has faded in)
    const Pg = cameraPosition.add(rdw.mul(tScene)), pageThere = join ? onPage(Pg).toVar() : null;
    const camUnder = join ? camIn.and(entered.not().or(cameraPosition.y.lessThan(o.host.height(cameraPosition.xz)))) : null;
    If(join ? bool(false) : entered, () => {
      const deepIn = rrsWith(opt, TURB).mul(env.ambient.add(env.sunColor.mul(max(env.sunDir.y, 0)))).mul(Math.PI * 0.6);
      res.assign(vec4(deepIn, cameraViewMatrix.mul(vec4(toWorld(q0), 1)).z));
    }).ElseIf(join ? camUnder : camIn, () => {
      const u = tn.toVar(), up2 = float(0).toVar(), aerU = float(0).toVar(), opq = float(0).toVar();
      Loop(steps, () => {
        const q = ro.add(rd.mul(u)), da = bothAt(q), d = da.x, st = stepFrom(q, d);
        If(d.greaterThan(voxel * 0.04), () => { up2.assign(1); Break(); });
        if (o.bedHeight) { const qw = toWorld(q); If(qw.y.lessThan(o.bedHeight(qw.xz)), () => { opq.assign(1); Break(); }); }
        If(u.greaterThan(tEnd).or(inside(q).not()), () => { Break(); });
        aerU.addAssign(da.y.mul(st));
        u.addAssign(st);
      });
      // (no surface within the box along this ray: nothing of this water to draw here (the haze is the post's); drawing the
      // box's own face would show it as a plane)
      If(up2.lessThan(0.5).and(opq.lessThan(0.5)), () => { Discard(); });
      const Pu = ro.add(rd.mul(u)), Pwu = toWorld(Pu);
      // the surface from below: the normal toward the air is the field's gradient; refracted out, or reflected past the
      // critical angle (the water below seen in it: its deep colour)
      const Nu = gradAt(Pu), Nwu = dirToWorld(Nu), outD = refract(rdw, Nwu.negate(), ior), tirU = dot(outD, outD).lessThan(1e-4);
      const cosU = abs(dot(rdw, Nwu)), Fu = select(tirU, float(1), fresnel(cosU, 1 / ior));
      const deepBelow = rrsWith(opt, TURB).mul(env.ambient.add(env.sunColor.mul(max(env.sunDir.y, 0)))).mul(Math.PI * 0.6);
      const sky = select(tirU, vec3(0), env.sky(normalize(vec3(outD.x, max(outD.y, 0.01), outD.z)))).add(env.sunColor.mul(smoothstep(0.9990, 0.9998, dot(normalize(select(tirU, rdw, outD)), normalize(env.sunDir)))).mul(30));
      const fromBelow = sky.mul(float(1).sub(Fu)).add(deepBelow.mul(Fu));
      // (what is beyond: the surface, the reef (the frame's colour there), or the sea past the box (its own haze: the post))
      const surfC = select(up2.greaterThan(0.5), fromBelow, select(opq.greaterThan(0.5).or(u.lessThan(tEnd)), sceneColor(screenUV), deepBelow));
      // bubble clouds: aerated water scatters; lit by what reaches that depth (the sun and sky through the water above)
      const tauB = aerU.mul(U.bubbleScatter).mul(o.bubbles ? 1 : 0.12), cloud = o.bubbles ? puffScatter(tauB).R : float(1).sub(exp(tauB.negate()));
      const litB = env.ambient.mul(1 / Math.PI).add(env.sunColor.mul(0.25 / Math.PI)).mul(0.9);
      const colU = mix(surfC, litB, cloud);
      const vzU = cameraViewMatrix.mul(vec4(select(up2.greaterThan(0.5), Pwu, toWorld(ro.add(rd.mul(min(u, tEnd))))), 1)).z;
      res.assign(vec4(colU, vzU));
    }).Else(() => {
      if (join) If(entered, () => { If(pageThere, () => { Discard(); }); hit.assign(1); });
      // (o.host: a ray still in the air after `steps` goes on for half as many again at four times coneSteps' least width
      // (chosen: skimming the whole box from far off, a few decimetres over the water, it creeps; a sheet thinner than that
      // along the look can be stepped over, by these rays alone))
      // (o.press: the distance to the lowered surface, within the band of the run's own. Over the run's own surface a ray steps as far as it would without; under it, in the hollow, shorter by the
      // hollow's own slope added to the distance's, or it went through its rim)
      const pressed = press ? (mine ? bool(true) : press.near(cameraPosition, rdw).toVar()) : null, lowered = (q, d) => { if (pressed) If(pressed.and(abs(d).lessThan(band)), () => { d.addAssign(press.down(toWorld(q), d)); }); return d; };
      Loop(join ? Math.round(steps * 1.5) : steps, ({ i }) => {
        if (join) If(hit.greaterThan(0.5), () => { Break(); });
        const q = ro.add(rd.mul(t)), step = () => {
        const a = RC ? riseAt(q).toVar() : null, d = (a ? a.x : fastAt(q)).toVar();
        // (the frames carried along their velocities only within half the band of the surface: the outline is theirs)
        If(abs(d).lessThan(band * 0.5), () => { d.assign(sdfAt(q)); });
        if (chopD) d.assign(a ? liftOff(q, d, a) : chopD(q, d));
        const d0 = pressed ? d.toVar() : d; lowered(q, d);
        If(d.lessThan(voxel * 0.04), () => { hit.assign(1); Break(); });
        tPrev.assign(t);
        // (a ray grazing the water creeps toward it by a share of its height each step; so a step is never shorter than
        // `coneSteps` pixels' width at that distance (2: chosen). It may then cross into the water, and the halvings below
        // find the crossing; a sheet thinner than that step, two pixels wide or less, can be stepped over)
        const st0 = max(pressed ? select(pressed, max(select(d0.greaterThan(0), stepFrom(q, d0), float(0)), stepFrom(q, d).div(float(1).add(press.steep))), stepFrom(q, d0)) : stepFrom(q, d), t.mul(pixelAngle).mul(join ? select(int(i).greaterThan(steps), float(4), float(1)).mul(o.coneSteps ?? 2) : o.coneSteps ?? 2));
        t.addAssign(!TP && o.coarse && o.coarseTop && coarseCell ? select(d.greaterThan(band * 0.9), max(st0, join ? select(easeW(q).lessThan(0.999), grazeStep(q, rd, true), grazeStep(q, rd)) : grazeStep(q, rd)), st0) : st0);
        };
        // (clear of the water by the columns' tops: on at once, the field itself not read)
        if (TP) { const over = overTops(q, rd).toVar(); If(over.greaterThan(band * 0.85), () => { tPrev.assign(t); t.addAssign(over); }).Else(step); } else step();
        If(t.greaterThan(tEnd), () => { Break(); });
      });
      if (join) If(hit.lessThan(0.5).and(t.lessThan(tEnd)), () => { hit.assign(1); entryDbg.assign(2); });
      const met = () => {
      // (back to the crossing: halvings between the last point outside and the first inside)
      const lo = tPrev.toVar(), hi = t.toVar();
      Loop(6, () => { const m = lo.add(hi).mul(0.5), qm = ro.add(rd.mul(m)), dm0 = chopD ? chopD(qm, sdfAt(qm)) : sdfAt(qm), dm = pressed ? lowered(qm, dm0.toVar()) : dm0; If(dm.lessThan(0), () => { hi.assign(m); }).Else(() => { lo.assign(m); }); });
      const P = ro.add(rd.mul(hi)), Pw = toWorld(P);
      setOptics(Pw);
    if (join) {
      // (over the page's surface, seen in this pixel at the same height: its share by its place across the overlap and in time,
      // drawn 2 cm in front; anywhere else whole, at its own depth)
      If((o.joinNear ? pageThere.and(sideOf(P).lessThan(join.overlap).or(U.hostW.lessThan(JOIN_T))) : pageThere).and(abs(Pw.y.sub(Pg.y)).lessThan(0.3)), () => { sdfA.assign(smoothstep(0, join.overlap, sideOf(P)).mul(smoothstep(0, JOIN_T, U.hostW))); faded.assign(1); });
    }
      // (o.press: the foam on the water is pressed down with it: how much of it there is, is read at the run's own surface over this place, not as deep in the water as the hollow is)
      const dP = pressed ? float(0).toVar() : null, PS = pressed ? P.toVar() : P;
      if (pressed) If(pressed, () => { dP.assign(chopD ? chopD(P, sdfAt(P)) : sdfAt(P)); PS.assign(P.sub(gradAt(P).mul(dP))); });
      const vel = velAt(PS), aerS = aerAt(PS), scatS = rch ? scatAt(PS) : aerS;
      // (the pixel's footprint on the water here, along the look: for normalBlurFootprint)
      const fp0 = hi.mul(pixelAngle).div(max(abs(rdw.y), o.chopMinCos ?? 0.15));
      const gH = gradAt(P).toVar(), gP = o.sunEnters && !LV ? gH : null;
      let N0 = shadeNormal(P, gH, fp0), varianceHere = variance;
      // (o.press: the lowered surface's slope, before the wind's ripples are laid on it)
      if (pressed) { const n = N0.toVar(), h = 0.015; N0 = n; If(pressed, () => { const up = dirToWorld(n).toVar(), by = e => press.down(Pw.add(e), dP.add(dot(up, e))).sub(press.down(Pw.sub(e), dP.sub(dot(up, e)))).div(2 * h); n.assign(normalize(n.add(dirToBox(vec3(by(vec3(h, 0, 0)), by(vec3(0, h, 0)), by(vec3(0, 0, h))))))); }); }
      if (o.chop) {
        // (the wind sea's slope on the surface, full where it faces up and fading to none on a vertical face; its unresolved
        // part added to the variance as the footprint grows)
        // (the wind's ripples ride on the face as on the flat: their slopes laid in the surface's own tangent plane, along the
        // world's x and z as they fall on it, so a steep face carries them too, resolved, not as a frosted blur)
        // (laid by the way the surface faces, in the box's own frames: sea.js chopOnFace)
        const n0w = dirToWorld(N0), mu = max(abs(dot(n0w, rdw)), o.chopMinCos ?? 0.15), fp = hi.mul(pixelAngle).div(mu);
        const cs = chopOnFace(o.chop, { normal: N0, place: P, level: Pw.xz, turn: dirToBox, footprint: fp });
        N0 = normalize(N0.sub(cs.slope));
        // (what the drawn slopes carry is the cascades' less what the footprint fades; the rest of Cox-Munk's is left to the
        // unresolved slopes)
        varianceHere = slopes.exact ? undrawnSlopes(slopes, cs.variance) : max(vec2(cm.up, cm.cross).sub(vec2(...chopAll).sub(cs.variance)), vec2(cm.up * 0.2, cm.cross * 0.2));
      }
      // (at a silhouette the field's normal, with the detail and the ripples on it, can turn away from the eye, where no
      // facet the eye sees can face: it is tilted back until it faces the eye at least a little (cosine 0.08), else the
      // crest's edge and every small fragment above it shade black: Fresnel's 1, no light in, the reflection into the water)
      const Nraw = dirToWorld(detailNormal(P, N0, vel, o.detailFootprint ? fp0 : null)), V = rdw.negate();
      if (o.detailFootprint) varianceHere = varianceHere.add(vec2(detailVariance(fp0)));
      const Nw = normalize(Nraw.add(V.mul(max(float(o.minFacing ?? 0.08).sub(dot(Nraw, V)), 0)))), N = dirToBox(Nw);
      // reflection: the sky averaged over the unresolved slopes, the sun's glitter
      // what the surface sees of the sky and the sun: through the water a ray toward each crosses (none for open sky; the lip
      // overhead, tinted; the wave's body, nothing)
      // (a ray starts from the field's own surface, whose distances it goes by: with chopDisplace, or press, the one drawn lies up to a few decimetres over it or under, and a low ray from under it ran
      // metres through water that is not there. And a reflection that points into the surface it comes off, as from a ripple's far side at a low look, meets the water beside the ripple and is
      // turned up again there: followed as from a facet along the surface. Before, it was lost in the wave: dark patches with hard edges on a face)
      const dH = chopD || pressed ? sdfAt(P).toVar() : null, from = !dH || (o.evenWays === false && !pressed) ? P : P.sub(gH.mul(dH)).toVar(), R0 = reflect(rd, N), Rb = o.evenWays === false || facetMirror ? R0 : (r => r.sub(gH.mul(min(dot(r, gH), 0).mul(2))).toVar())(R0.toVar());
      // (o.skyline: before the wave the one ray says all or nothing, where the slopes too small to draw spread it over 7 to 9 degrees: patches and dashes a pixel sharp; there by the shares
      // over the wave's skyline)
      const behindIt = o.skyline ? o.skyline({ p: Pw, ray: reflect(V.negate(), Nw) }) : null, past = behindIt && !facetMirror ? { ...(o.lobe ? { line: behindIt.angle } : skyShare({ normal: Nw, view: V, variance: varianceHere, skyline: behindIt.angle, ior })), weight: float(behindIt.weight).toVar() } : null;
      // (where that rule holds all, the mirrored ray's own walk through the water would be thrown away: it is not walked)
      // (facetMirror: from the surface drawn, over a press's hollow from the run's own, PS: the drawn one lies under that water)
      const walk = () => (facetMirror ? byDistance(PS, R0, 16, o.reflectFar ?? 18) : wayThrough(from, Rb, LOOKS.mirrored, o.reflectFar ?? 18)), Wr = past ? vec2(0, 1).toVar() : walk().toVar(); if (past) If(past.weight.lessThan(0.999), () => { Wr.assign(walk()); });
      const Lr = Wr.x, Ls = waterAlong(from, sunBox(), LOOKS.sun), Lu = waterAlong(from, normalize(N.add(vec3(0, 1, 0))), LOOKS.sky);
      const tintR = exp(ext.add(vec3(TURB)).mul(Lr).negate()), sunVis = exp(ext.add(vec3(TURB)).mul(Ls).negate()), skyVis = exp(ext.add(vec3(TURB)).mul(Lu).negate());
      // (o.foamOwnLoss: what reaches foam and bubbles through the water)
      const toFoam = o.foamOwnLoss ? transport(TURB, float(0)) : null, kept = v => (o.skyOn ? vec3(v).toVar() : v), skyFoam = kept(toFoam ? exp(toFoam.mul(Lu).negate()) : skyVis);
      // (o.skyOn: the light of a low sun's glow and the sun's through the wave (lowLightThrough); and o.skyline's `open`: what stands over the wave's line toward the sun, of the sun and, a vec3, of the glow, and the water
      // on the way past where the walk above ends)
      const open = o.skyOn && behindIt ? behindIt.open ?? null : null, lowT = o.skyOn && toFoam ? lowLightThrough(open ? Ls.add(open.far) : Ls, toFoam).toVar() : null;
      const sunFoam = kept(lowT ? (open ? mix(lowT, vec3(1), open.sun) : lowT) : toFoam ? exp(toFoam.mul(Ls).negate()) : sunVis), glowFoam = lowT ? kept(open ? mix(lowT, vec3(1), open.glow) : lowT) : sunFoam;
      const refl0 = skyReflection({ normal: Nw, view: V, sky: env.sky, wind: env.wind?.dir ?? vec2(1, 0), variance: varianceHere, ior, envMap: env.envMap ?? null, ...(o.lobe && !facetMirror ? { lobe: true, turned: Wr.x.greaterThan(0.02), ...(past ? { past: { line: past.line, weight: past.weight, light: waveFace({ optics: opt, turbid: TURB, ambient: env.ambient, sunColor: env.sunColor }) } } : {}) } : past ? { raise: past.raise.mul(past.weight) } : {}) });
      // (a reflected ray that goes through water sees that water's own light where it is thick, its sky through it where thin)
      const Edr = env.ambient.add(env.sunColor.mul(0.5));
      // (o.reflectEntry (opt-in): a reflected ray that meets water again meets it at that water's surface, which reflects
      // by Fresnel's law too, at the angle it meets it (wayThrough's; with that water taken as level a ray along a barrel's wall, which the wall
      // reflects again, was lost in it: dark patches with hard edges). A ray skimming a sea of swells (a look along
      // the water from near it) meets the next swell's back at a grazing angle and is mostly reflected again, the sky; a
      // ray up into a lip overhead meets it steeply and goes in, tinted. Without it every reflected ray through water took
      // the water's own dark colour, and from the water's level the whole sea read dark beside the page's own)
      const F2 = o.reflectEntry ? fresnel(clamp(o.evenWays === false || facetMirror ? abs(dirToWorld(Rb).y) : Wr.y, 0.02, 1), ior) : float(0), tintRe = o.reflectEntry ? vec3(1).sub(vec3(1).sub(tintR).mul(float(1).sub(F2))) : tintR;
      const refl = { color: refl0.color.mul(tintRe).add(rrsWith(opt, TURB).mul(Edr).mul(vec3(1).sub(tintRe)).mul(refl0.fresnel)), fresnel: refl0.fresnel };
      // (before the wave the slopes seen mirror by their mean share, on open water, share 1, by the facet's own as without: a crest a pixel wide, seen edge-on, mirrored all by its one facet and let no
      // light out from below, a line of dark dots)
      const near = past && !o.lobe ? float(1).sub(past.share).mul(past.weight) : null;
      if (past && o.lobe) refl.color = mix(refl.color, refl0.before, past.weight);
      else if (past) { refl.fresnel = mix(refl0.fresnel, past.mirrored, near); refl.color = mix(refl.color, mix(waveFace({ optics: opt, turbid: TURB, ambient: env.ambient, sunColor: env.sunColor }).mul(refl.fresnel), refl0.color.mul(refl.fresnel.div(max(refl0.fresnel, 1e-4))), past.share), past.weight); }
      // (o.sparkle (opt-in): { time, density, rate }: the glitter broken into the sun's single glints, as the page's own sea
      // draws them (sea.js's glitterSparkle over the pixel's footprint on the surface))
      const gl = sunGlitter({ normal: Nw, view: V, sunDir: env.sunDir, wind: env.wind?.dir ?? vec2(1, 0), variance: varianceHere, ior });
      let spk = float(1);
      if (o.sparkle) {
        const sv = float(1).toVar(), fpS = hi.mul(pixelAngle).div(max(abs(dot(Nw, V)), 0.02));
        If(gl.greaterThan(1e-3), () => { sv.assign(glitterSparkle({ glitter: gl, position: Pw.xz, footprint: fpS, view: V, normal: Nw, time: o.sparkle.time, ...(o.sparkle.density ? { density: o.sparkle.density } : {}), ...(o.sparkle.rate ? { rate: o.sparkle.rate } : {}) })); });
        spk = sv;
      }
      // (no glint brighter than the sun's own image mirrored there, as sea.js's: one counted where hardly any was expected would pass a half float)
      const counted = env.sunColor.mul(gl).mul(spk), glint = (o.sparkle ? min(counted, sunImage(env.sunColor, dot(Nw, V), ior)) : counted).mul(sunVis);
      // into the water: refracted, marched to where it leaves, meets the scene, or goes deep
      // (o.entrySpread (opt-in, with exitSpread): the ripples here too small to draw turn the light on its way in, as they spread the
      // reflection and the glitter, by the same slopes left (varianceHere): four facets, sqrt 2 standard deviations along and across the
      // wind, each as much as its area turned to the eye, each let in by its own Fresnel share; what is not let in is what is reflected.
      // ES: each one's way in the box and its share)
      const ES = o.entrySpread && o.exitSpread ? (() => {
        const { tu, tc } = windFrame(Nw, env.wind?.dir ?? vec2(1, 0)), sd = sqrt(max(varianceHere, vec2(0))).mul(Math.SQRT2), all = float(0).toVar(), W = [];
        for (const t of [tu.mul(sd.x), tu.mul(sd.x).negate(), tc.mul(sd.y), tc.mul(sd.y).negate()]) {
          const m = normalize(Nw.add(t)).toVar(), c = dot(m, V).toVar(), a = max(c, 0).toVar(), f = select(c.greaterThan(1e-3), m, Nw);
          all.addAssign(a); W.push(vec4(refract(rd, dirToBox(f), 1 / ior), a.mul(float(1).sub(fresnel(a, ior)))).toVar());
        }
        return { W, T: W[0].w.add(W[1].w).add(W[2].w).add(W[3].w).div(max(all, 1e-4)).toVar() };
      })() : null;
      const Tin0 = ES ? ES.T : o.lobe ? float(1).sub(refl0.fresnel).toVar() : float(1).sub(fresnel(max(dot(Nw, V), 0), ior)), Tin = past && !o.lobe ? mix(Tin0, float(1).sub(past.mirrored), near) : Tin0;
      const dIn = refract(rd, N, 1 / ior).toVar();
      const s = float(voxel * 0.3).toVar(), out = float(0).toVar(), opaque = float(0).toVar(), enters = pressed ? select(pressed, project(Pw).z, float(1e3)).toVar() : null;
      aerSum.assign(0);
      // (with chopDisplace the hit lies on the moved surface; the march through the water starts on the field's own one,
      // the chop's lift taken off along the vertical, so it begins in water)
      const lift = chopD ? dH.sub(chopD(P, dH)).toVar() : float(0);
      const bounces = float(0).toVar(), P2 = (chopD ? P.sub(vec3(0, lift.max(0), 0)) : P).toVar(), base = float(0).toVar();
      // (o.light: the light met along the way, each stretch weighted by what of it reaches the eye (e^-depth, the water's own
      // extinction in the green and the bubbles' transport depth, in from the surface): the sun's path, its other depth, the
      // sky's path, its beam's slope and the bubbles; and the light where the bubbles are, weighted by them)
      // (o.exitSpread: at each meeting with the far side its ripples let a share out (exitTable) and send the rest back into the water,
      // where it is followed on, so no ray is all out or all in: what is left of the ray (left), the first way out (met: its share,
      // its length, its place and way), and the later ones' (l1, l2: place and share; d1, d2: way and length))
      const cOut = seenExtinction(opt, vec3(TURB), !!LV), exitAt = o.exitSpread ? exitTable((cm.up + cm.cross) / 2, ior, !!o.behind?.horizon) : null;
      // (the rest is followed only while what it could still show is over exitRest of the light beyond, in the color the water dims
      // least: its share, dimmed over the way so far)
      const cSee = min(min(cOut.x, cOut.y), cOut.z), exitRest = o.exitRest ?? 0.05;
      const SX = o.exitSpread ? { left: float(1).toVar(), T: float(0).toVar(), s: float(0).toVar(), met: float(0).toVar(), Q: vec3(0).toVar(), dir: vec3(0, 1, 0).toVar(), d0: vec3(dIn).toVar(), l1: vec4(0).toVar(), d1: vec4(0).toVar(), l2: vec4(0).toVar(), d2: vec4(0).toVar(), ...(o.behind?.horizon ? { h0: vec4(0).toVar(), h1: vec4(0).toVar(), h2: vec4(0).toVar() } : {}) } : null;
      const acc = LV ? { o: float(0).toVar(), W: float(0).toVar(), l: vec4(0).toVar(), b: float(0).toVar(), WB: float(0).toVar(), sB: float(0).toVar(), kB: float(0).toVar(), zB: float(0).toVar(), tB: float(0).toVar() } : null;
      Loop(inSteps, () => {
        const q = P2.add(dIn.mul(s.sub(base))), da = bothAt(q), d = da.x;
        if (LV) If(d.lessThan(0), () => {
          const st = min(stepFrom(q, d), 8), lv = LV.at(q.add(dIn.mul(st.mul(0.5)))), cg = ext.y.add(TURB), sb = da.y.mul(U.bubbleScatter), k = cg.add(sb.mul(0.15)).mul(st);
          const w = exp(acc.o.negate()).mul(float(1).sub(exp(k.negate())));
          acc.o.addAssign(k); acc.W.addAssign(w); acc.l.addAssign(lv.mul(w)); acc.b.addAssign(sb.mul(w));
          acc.tB.addAssign(sb.mul(st).mul(exp(cg.mul(s).negate())));
          const wb = w.mul(sb); acc.WB.addAssign(wb); acc.zB.addAssign(wb.mul(s)); acc.sB.addAssign(wb.mul(exp(cg.mul(lv.x).add(lv.y).negate()))); acc.kB.addAssign(wb.mul(exp(cg.mul(lv.z).negate())));
        });
        aerSum.addAssign(SX ? da.y.mul(stepFrom(q, d)).mul(SX.left) : da.y.mul(stepFrom(q, d)));
        // (the sea floor first, a little above it: the field's lowest crossing lies on the bed, and must not read as the water
        // leaving into air)
        if (o.bedHeight) { const qw = toWorld(q); If(qw.y.lessThan(o.bedHeight(qw.xz).add(voxel * 2)), () => { opaque.assign(2); Break(); }); }
        // (out through the surface; out through the box's sides or floor the ray is still in the sea beyond them: deep)
        If(inside(q).not(), () => { s.assign(1e3); Break(); });
        If(d.greaterThan(voxel * 0.04), () => {
          // (at the far surface: out, unless the ray meets it past the critical angle; then it is reflected back into the
          // water (total internal reflection) and goes on, up to two bounces: light carried along a curling sheet)
          const nq = SX && o.behind?.blur ? shadeNormal(q, gradAt(q)).toVar() : gradAt(q), r0 = SX ? null : refract(dIn, nq.negate(), ior);
          if (SX) {
            const e = ES ? mixedExit(ES.W, exitAt, nq, !!SX.h0) : exitAt(dIn, nq);
            If(SX.met.lessThan(0.5), () => { SX.met.assign(1); SX.T.assign(e.T); SX.s.assign(s); SX.Q.assign(q); SX.dir.assign(e.dir); if (SX.h0) SX.h0.assign(e.level); })
              .ElseIf(bounces.lessThan(1.5), () => { SX.l1.assign(vec4(q, SX.left.mul(e.T))); SX.d1.assign(vec4(e.dir, s)); if (SX.h1) SX.h1.assign(e.level); })
              .Else(() => { SX.l2.assign(vec4(q, SX.left.mul(e.T))); SX.d2.assign(vec4(e.dir, s)); if (SX.h2) SX.h2.assign(e.level); });
            SX.left.mulAssign(float(1).sub(e.T));
          }
          If(SX ? SX.left.mul(exp(cSee.mul(min(s, 60)).negate())).greaterThan(exitRest).and(bounces.lessThan(2)) : dot(r0, r0).lessThan(1e-4).and(bounces.lessThan(2)), () => {
            dIn.assign(reflect(dIn, nq.negate())); bounces.addAssign(1);
            P2.assign(q.sub(nq.mul(voxel * 0.3)));
            base.assign(s);
          }).Else(() => { out.assign(1); Break(); });
        });
        If(behindScene(toWorld(q), true, enters, stands), () => { opaque.assign(1); Break(); });
        s.addAssign(stepFrom(q, d));
        If(s.greaterThan(40), () => { s.assign(1e3); Break(); });
      });
      const lead = chopD ? lift.max(0).div(max(abs(SX ? SX.d0.y : dIn.y), 0.2)) : float(0), 
        // (the march stops two cells over the bed, or a long step carries it past: the way is to the bed itself)
        toBed = o.bedHeight ? select(opaque.greaterThan(1.5), (() => { const q = toWorld(P2.add(dIn.mul(s.sub(base)))); return select(dIn.y.lessThan(0), max(q.y.sub(o.bedHeight(q.xz)).div(max(abs(dIn.y), 0.2)), s.sub(base).negate()), float(0)); })(), float(0)).toVar() : null,
        thEnd = (chopD ? s.add(lead) : s).add(toBed ?? 0);
      // (its length as the light in the water is reckoned below: the first way out's and the rest's, each by its share)
      const th = SX ? select(SX.met.greaterThan(0.5), mix(min(thEnd, 40), SX.s.add(lead), SX.T), thEnd).toVar() : thEnd, Q = P2.add(dIn.mul(s.sub(base))), Qw = toWorld(toBed ? Q.add(dIn.mul(toBed)) : Q);
      // what lies beyond the water along that ray
      const NQ = SX ? null : LV ? shadeNormal(Q, gradAt(Q)) : gradAt(Q), dOut0 = SX ? SX.dir : refract(dIn, NQ.negate(), ior), tir = SX ? null : dot(dOut0, dOut0).lessThan(1e-4);
      const dOut = SX ? SX.dir : select(tir, reflect(dIn, NQ.negate()), dOut0), Qo = SX ? SX.Q : Q;
      const behind = vec3(0).toVar(), hit2 = float(0).toVar(), way2 = o.debug === 'cases' ? vec3(0).toVar() : null, wayDbg = o.debug === 'way' && o.behind ? vec3(0).toVar() : null;
      // (o.foldBed: the bed met outside the picture, read there, was the picture's edge row drawn down the water in streaks; folded
      // back in, foldIntoFrame, it is the bed near the edge)
      const bedSeen = () => sceneColor(o.foldBed ? foldIntoFrame(project(Qw).xy) : project(Qw).xy);
      const wayOut = () => {
          // out through the far surface into the air: on to the next surface (the tube's wall seen through the lip) or away
          const u = float(voxel).toVar(), again = float(0).toVar();
          Loop(24, () => {
            const q2 = Qo.add(dOut.mul(u)), d2 = fastAt(q2);
            If(inside(q2).not(), () => { Break(); });
            If(d2.lessThan(voxel * 0.04), () => { again.assign(1); Break(); });
            // (something opaque on the way, a surfer in the tube seen through the lip, the reef: the frame's colour there)
            If(behindScene(toWorld(q2)), () => { again.assign(2); Break(); });
            u.addAssign(stepFrom(q2, d2));
          });
          hit2.assign(again);
          // (debug 'cases': .x 1 out of steps before anything was met, .y the aeration of the water met, .z how far down the ray looks)
          if (way2) { const qe = Qo.add(dOut.mul(u)); way2.assign(vec3(select(again.lessThan(0.5).and(inside(qe)), float(1), float(0)), select(again.greaterThan(0.5).and(again.lessThan(1.5)), aerAt(qe.add(dOut.mul(voxel))), float(0)), dirToWorld(dOut).y)); }
          const Q2w = toWorld(Qo).add(dirToWorld(dOut).mul(u));
          // (the next surface, shaded simply: its reflection of the sky and deep water's colour)
          const n2 = dirToWorld(gradAt(Qo.add(dOut.mul(u)))), v2 = dirToWorld(dOut).negate();
          const r2 = skyReflection({ normal: n2, view: v2, sky: env.sky, variance, ior, taps: 1, envMap: env.envMap ?? null, ...(o.lobe ? { lobe: true } : {}) });
          const deep2 = rrsWith(opt, TURB).mul(env.ambient.add(env.sunColor.mul(max(env.sunDir.y, 0))));
          behind.assign(select(again.greaterThan(1.5), thingColor(project(Q2w).xy), select(again.greaterThan(0.5), r2.color.add(deep2), beyond(Q2w, dirToWorld(dOut)))));
      };
      // (o.leaveDrop: the light a thing in the water sends up spreads as it leaves: 1 / n^2 of its radiance, beside the surface's
      // own loss. The sky through a lip goes in and out again and keeps all of it)
      const leaves = c => (o.leaveDrop ? c.mul(1 / (ior * ior)) : c);
      const inWaterEnd = to => If(opaque.greaterThan(1.5), () => { to.assign(leaves(o.solidColor ? o.solidColor(Qw) : bedSeen())); })
        .ElseIf(opaque.greaterThan(0.5), () => { to.assign(leaves(thingColor(project(Qw).xy))); });
      // (o.behind (opt-in, with exitSpread): { follow, later, foam, steps }, what is seen out through the far side. follow: each way out
      // followed through the air until it meets something or leaves the box, `steps` (256) at most: within a few metres of water a step is half a metre, and the box a hundred metres long, none finer than the picture
      // resolves there (the eye's own march's rule); one that still runs out within a
      // voxel of water is skimming it, and is drawn as meeting it there; one that runs out farther from any has nothing before it, the open sky or sea.
      // Without it 24 steps, then the open sky. later: the later ways out followed too, those that could show 1/50 or more of what is
      // there (chosen); else the open sky at once. foam: the water met drawn with its own bubbles and foam, by the white law and in
      // the light that gets to it, as where the eye meets it; else as clear water)
      // horizon: light that leaves about the level goes partly to the sky and partly to the sea, by the ripples too small to draw: where 2 % or more goes either way
      // (chosen) two ways are followed, the mean one of each part, and mixed by their shares; else a ray took one side whole, a hard edge
      const inLight = ({ l = null, sunPath = min(l.x, 40), entered = null, sIn = null, bub, look, Lp, T, deep }) => {
        const c = ext.add(vec3(TURB)).add(vec3(bub.mul(0.02))), way = min(Lp, float(1).div(max(c.y, 0.05))).toVar(), path = sunPath.add(way).toVar(), sd = sunBox();
        const beam = sIn ?? (() => { const e = l.w.clamp(0.02, 1), h = normalize(vec3(sd.x, 1e-6, sd.z)), r = sqrt(float(1).sub(e.mul(e))); return vec3(h.x.mul(r), e, h.z.mul(r)).negate(); })();
        const sunIn = l ? exp(transport(TURB, float(0)).mul(sunPath).add(l.y).negate()) : exp(transport(TURB, bub).mul(sunPath).negate());
        const scattered = env.sunColor.mul(T).mul(entered ? entered.x.mul(entered.y).mul(entered.z) : float(1)).mul(forwardOrders({ cos: dot(beam, look).negate(), path, absorption: opt.absorption, scatter: scat.add(vec3(TURB)), bubbles: l ? bub.mul(way).div(max(path, 1e-3)) : bub })).mul(l ? exp(l.y.negate()) : float(1));
        const up = max(normalize(env.sunDir).y, 0), Ed = l ? env.ambient.mul(exp(l.z.mul(transport(TURB, float(0))).negate())).add(env.sunColor.mul(sunIn).mul(l.w.clamp(0, 1))) : o.bodyView ? env.ambient.add(env.sunColor.mul(up).mul(float(1).sub(fresnel(up, ior))).mul(sunIn)) : env.ambient.add(env.sunColor.mul(sunIn).mul(0.5));
        return { scattered, body: rrsWith(opt, TURB.add(bub)).mul(Ed).mul(deep).mul(o.bodyView === 'level' ? float(1) : o.bodyView ? T.div(1 - fresnelJS(1, ior)) : T.mul(T)) };
      };
      const BH = SX && o.behind ? { follow: false, later: false, foam: false, horizon: false, light: false, ...o.behind } : null, BHn = BH ? (BH.follow ? BH.steps ?? 256 : 24) : 0;
      const later = vec3(0).toVar();
      // (light: the water met is lit by what reaches it: into it along the refracted look for `lightSteps` (12, chosen) steps
      // of a voxel to two metres, with the sun's way to it through the water (the light volume's along the look, if there is one), and from that the sun's light scattered through it and the
      // body's own, by the very laws the eye's own water has (inLight). Without it, it has a deep level sea's light: a wall that
      // is green with the sun through it when seen directly was nearly black seen through a lip. What lies beyond it is left out)
      const glowIn = (q2, dir, n2w) => {
        const nb = dirToBox(n2w).toVar(), into = refract(dir, nb, 1 / ior).toVar(), T2 = float(1).sub(fresnel(abs(dot(nb, dir)), ior));
        const s2 = float(voxel * 0.25).toVar(), od = float(0).toVar(), W = float(0).toVar(), l = vec4(0).toVar(), b = float(0).toVar(), left = float(0).toVar();
        Loop(BH.lightSteps ?? 12, () => {
          const q = q2.add(into.mul(s2)), da = bothAt(q).toVar(), st = clamp(stepFrom(q, da.x), voxel, 2).toVar();
          If(inside(q).not(), () => { Break(); });
          If(da.x.greaterThan(voxel * 0.04), () => { left.assign(1); Break(); });
          If(da.x.lessThan(0), () => {
            const sb = da.y.mul(U.bubbleScatter), k = ext.y.add(TURB).add(sb.mul(0.15)).mul(st), w = exp(od.negate()).mul(float(1).sub(exp(k.negate()))).toVar();
            od.addAssign(k); W.addAssign(w); if (LV) l.addAssign(LV.at(q.add(into.mul(st.mul(0.5)))).mul(w)); b.addAssign(sb.mul(w));
          });
          s2.addAssign(st);
        });
        const Lp = select(left.greaterThan(0.5), min(s2, 20), float(20)).toVar(), bub = b.div(max(W, 1e-6)).toVar(), sd = sunBox();
        const L = inLight({ ...(LV ? { l: l.div(max(W, 1e-6)).toVar() } : { sunPath: min(waterAlong(q2, sd, LOOKS.sun).add(min(Lp, 3).mul(0.5)), 20).toVar(), entered: o.sunEnters ? sunEntered(nb, sd, (cm.up + cm.cross) / 2, ior).toVar() : null, sIn: refract(sd.negate(), nb.mul(select(dot(nb, sd).greaterThan(0), float(1), float(-1))), 1 / ior) }), bub, look: into, Lp, T: T2, deep: select(left.greaterThan(0.5), float(1).sub(exp(s2.div(-4))), float(1)) });
        return select(W.greaterThan(1e-5), L.scattered.add(L.body), vec3(0));
      };
      const beyondWay = (k, from, dir, len, seen) => {
        const u = float(voxel).toVar(), u0 = float(0).toVar(), met = float(0).toVar(), gone = float(0).toVar(), n = float(0).toVar(), dEnd = float(0).toVar(), dw = dirToWorld(dir).toVar();
        Loop(BHn, () => {
          const q2 = from.add(dir.mul(u)), over = TP && BH.follow ? overTops(q2, dir).toVar() : null, d2 = (over ? select(over.greaterThan(band * 0.85), float(band), fastAt(q2)) : fastAt(q2)).toVar();
          If(inside(q2).not(), () => { gone.assign(1); Break(); });
          If(d2.lessThan(voxel * 0.04), () => { met.assign(1); Break(); });
          If(behindScene(toWorld(q2)), () => { met.assign(2); Break(); });
          u0.assign(u); dEnd.assign(d2); n.addAssign(1);
          // (over open water by the columns' tops, as the eye's own march)
          const st = BH.follow ? max(stepFrom(q2, d2), hi.add(len).add(u).mul(pixelAngle).mul(o.coneSteps ?? 2)) : stepFrom(q2, d2);
          if (over) u.addAssign(max(over, st)); else u.addAssign(BH.follow && o.coarse && o.coarseTop && coarseCell ? select(d2.greaterThan(band * 0.9), max(st, join ? select(easeW(q2).lessThan(0.999), grazeStep(q2, dir, true), grazeStep(q2, dir)) : grazeStep(q2, dir)), st) : st);
        });
        const ranOut = met.add(gone).lessThan(0.5).toVar();
        if (BH.follow) If(ranOut.and(dEnd.lessThan(voxel)), () => { met.assign(1); u.assign(u0); });
        If(met.greaterThan(1.5), () => { seen.assign(thingColor(project(toWorld(from.add(dir.mul(u)))).xy)); })
          .ElseIf(met.greaterThan(0.5), () => {
            // (its normal tilted until it faces the look a little, as the eye's own: turned away it reflects nothing, and was black)
            const b = u.toVar();
            if (BH.follow) { const a = u0.toVar(); Loop(4, () => { const m = a.add(b).mul(0.5); If(fastAt(from.add(dir.mul(m))).lessThan(0), () => { b.assign(m); }).Else(() => { a.assign(m); }); }); }
            const q2 = from.add(dir.mul(b)).toVar(), n2b = gradAt(q2).toVar(), n2w = dirToWorld(n2b), n2 = normalize(n2w.sub(dw.mul(max(float(o.minFacing ?? 0.08).add(dot(n2w, dw)), 0)))).toVar();
            // (none of the wind's ripples is drawn on it, so its reflection is spread by all of them)
            const r2 = skyReflection({ normal: n2, view: dw.negate(), sky: env.sky, variance: vec2(cm.up, cm.cross), ior, taps: 1, envMap: env.envMap ?? null, ...(o.lobe ? { lobe: true } : {}) });
            const level = () => rrsWith(opt, TURB).mul(env.ambient.add(env.sunColor.mul(max(env.sunDir.y, 0))));
            const col = r2.color.add(BH.light === true ? glowIn(q2, dir, n2) : BH.light ? level().add(BH.light) : level()).toVar();
            if (BH.foam) {
              // (its bubbles: over its first metre along the look, only where that is water)
              const tau2 = float(0).toVar(), aer2 = aerAt(q2).toVar();
              Loop(5, ({ i }) => { const e = bothAt(q2.add(dir.mul(float(i).add(0.5).mul(0.2)))); tau2.addAssign(select(e.x.lessThan(0), e.y.mul(0.2), float(0))); });
              tau2.mulAssign(U.bubbleScatter);
              If(max(tau2, aer2).greaterThan(0.01), () => {
                const cT = o.foamOwnLoss ? transport(TURB, float(0)) : ext.add(vec3(TURB)), l = normalize(env.sunDir);
                const L2 = waterAlong(q2, sunBox(), LOOKS.sun), sun2 = (o.skyOn && o.foamOwnLoss ? lowLightThrough(L2.toVar(), cT) : exp(cT.mul(L2).negate())).toVar(), sky2 = exp(cT.mul(waterAlong(q2, normalize(n2b.add(vec3(0, 1.01, 0))), LOOKS.sky)).negate()).toVar();
                const top2 = o.foamTop ? scatAt(q2).mul(U.bubbleScatter).mul(o.foamTop).toVar() : null; if (top2) tau2.assign(max(tau2.sub(top2), 0));
                const w2 = o.bubbles ? puffScatter(tau2).R : float(1).sub(exp(tau2.mul(-0.35)));
                const lit2 = (o.skyOn ? o.skyOn({ normal: n2, up: sky2, glow: sun2, sun: env.sunColor.mul(sun2), air: aer2 }) : env.ambient.mul(sky2)).mul(1 / Math.PI).add(env.sunColor.mul(sun2).mul(max(dot(n2, l), 0).mul(1 / Math.PI).add(hgPhase(dot(dw, l), 0.6).mul(0.35)))).mul(0.85);
                col.assign(mix(col, lit2, w2.mul(0.92)));
                if (o.foam) { const f = o.foam({ p: toWorld(q2), n: n2, aer: aer2, vel: dirToWorld(velAt(q2)), flow: () => dirToWorld(flowOf(q2)), tear: () => tearAt(q2), before: age => toWorld(carriedBack({ p: q2, flow: flowOf, age })), ...(o.foamTop ? { top: top2, air: aer2.mul((o.bubbles?.voidAt1 ?? 0.1) * o.foamTop) } : {}), sunVis: sun2, skyVis: sky2 }); col.assign(mix(col, f.color, clamp(f.cover, 0, 1))); }
              });
            }
            seen.assign(col);
          }).Else(() => { seen.assign(beyond(toWorld(from.add(dir.mul(u))), dw)); });
        If(k.equal(0), () => {
          hit2.assign(met);
          if (way2) way2.assign(vec3(max(way2.x, select(ranOut, float(1), float(0))), select(met.greaterThan(0.5).and(met.lessThan(1.5)), aerAt(from.add(dir.mul(u.add(voxel)))), float(0)), dw.y));
          // (debug 'way': the way's length over 20 m, the distance to the water it ran out at over 0.3 m, the steps over all it may take)
          if (wayDbg) wayDbg.assign(vec3(u.div(20), select(ranOut, dEnd.div(0.3).add(0.1), float(0)), n.div(BHn)));
        });
      };
      if (BH) {
        const share = w => w.w.mul(exp(cSee.mul(min(w.s, 60)).negate()));
        Loop(BH.later ? 3 : 1, ({ i }) => {
          const k = int(i), first = k.equal(0), L = select(k.equal(1), SX.l1, SX.l2), D = select(k.equal(1), SX.d1, SX.d2), seen = vec3(0).toVar();
          const from = select(first, SX.Q, L.xyz).toVar(), dir = select(first, SX.dir, D.xyz).toVar(), len = select(first, SX.s, D.w).toVar(), w = select(first, SX.T, L.w).toVar();
          If(select(first, w.greaterThan(1e-3), share({ w, s: len }).greaterThan(0.02)), () => {
            if (!BH.horizon) { beyondWay(k, from, dir, len, seen); return; }
            const lv = select(first, SX.h0, select(k.equal(1), SX.h1, SX.h2)).toVar(), { below, density } = belowLevel(lv), split = below.greaterThan(0.02).and(below.lessThan(0.98)).toVar();
            const flat = normalize(dir.xz.add(vec2(1e-6, 0))).toVar(), sum = vec3(0).toVar();
            Loop(2, ({ i: part }) => {
              const low = int(part).equal(0), one = vec3(0).toVar(), way = dir.toVar(), w1 = select(split, select(low, below, float(1).sub(below)), select(low, float(1), float(0))).toVar();
              If(split, () => { const y = select(low, lv.x.sub(lv.y.mul(density).div(below)).clamp(-0.99, -0.002), lv.x.add(lv.y.mul(density).div(float(1).sub(below))).clamp(0.002, 0.99)), r = sqrt(float(1).sub(y.mul(y))); way.assign(vec3(flat.x.mul(r), y, flat.y.mul(r))); });
              If(w1.greaterThan(0), () => { beyondWay(k, from, way, len, one); sum.addAssign(one.mul(w1)); });
            });
            seen.assign(sum);
          })
            .ElseIf(first.not().and(w.greaterThan(1e-3)), () => { seen.assign(beyond(toWorld(from), dirToWorld(dir))); });
          If(first, () => { behind.assign(seen); }).Else(() => { later.addAssign(seen.mul(exp(cOut.mul(min(len, 60)).negate())).mul(w)); });
        });
      }
      if (SX && !BH?.later) for (const [l, d] of [[SX.l1, SX.d1], [SX.l2, SX.d2]]) If(l.w.greaterThan(1e-3), () => { later.addAssign(beyond(toWorld(l.xyz), dirToWorld(d.xyz)).mul(exp(cOut.mul(min(d.w, 60)).negate())).mul(l.w)); });
      const atEnd = SX ? vec3(0).toVar() : behind;
      if (SX) { inWaterEnd(atEnd); if (!BH) If(SX.T.greaterThan(1e-3), wayOut); } else inWaterEnd(behind).ElseIf(out.greaterThan(0.5), wayOut).Else(() => { behind.assign(vec3(0)); });
      // (how much of the body's own light this path makes: all of it where the ray never leaves (past 40 m, where what is
      // behind is down to a few per cent, so the switch does not show), else by its length, 1 - e^(-t/4): chosen)
      const deepEnd = select(out.lessThan(0.5).and(opaque.lessThan(0.5)), float(1), float(1).sub(exp(min(thEnd, 40).div(-4))));
      const deep = SX ? mix(deepEnd, float(1).sub(exp(SX.s.add(lead).div(-4))), SX.T) : deepEnd;
      // (with exitSpread and the light volume on, what is seen out through the far side keeps only the light nothing scattered,
      // absorption and all the scattering (seenExtinction): the rest is the volume's to give, and must not be counted twice)
      const cPlain = ext.add(vec3(TURB.mul(0.3))), atten = (c, L) => exp(c.mul(min(L, 60)).negate());
      const through = SX ? behind.mul(atten(cOut, SX.s.add(lead))).mul(SX.T).add(later).add(atEnd.mul(atten(cPlain, thEnd)).mul(SX.left)).mul(Tin)
        : behind.mul(atten(cPlain, th)).mul(Tin).mul(select(out.greaterThan(0.5).and(tir.not()), float(1).sub(fresnel(abs(dot(NQ, dIn)), 1 / ior)), float(1)));
      // the sun's light scattered along the path, lit over its own path in (a march toward the sun from the path's middle)
      const sd = sunBox(), lvM = LV ? acc.l.div(max(acc.W, 1e-6)).toVar() : null, entered3 = gP ? sunEntered(gP, sd, (cm.up + cm.cross) / 2, ior).toVar() : null;
      // (o.light: the beam's direction from its mean slope, its bearing the sun's)
      const sIn = LV ? (() => { const e = lvM.w.clamp(0.02, 1), h = normalize(vec3(sd.x, 1e-6, sd.z)); return vec3(h.x.mul(sqrt(float(1).sub(e.mul(e)))), e, h.z.mul(sqrt(float(1).sub(e.mul(e))))).negate(); })() : refract(sd.negate(), N.mul(select(dot(N, sd).greaterThan(0), float(1), float(-1))), 1 / ior);
      // (the sun's path in to the path's middle: the water a ray from the surface point toward the sun crosses, and the depth
      // from the surface down to the middle, along the refracted sun)
      const sunPath = LV ? min(lvM.x, 40) : min(Ls.add(min(th, 3).mul(0.5)), 20);
      const aerMean = aerSum.div(max(SX ? select(SX.met.greaterThan(0.5), mix(thEnd, SX.s.add(lead), SX.T), thEnd) : th, 1e-3)), bub = LV ? acc.b.div(max(acc.W, 1e-6)) : aerMean.mul(U.bubbleScatter);
      const sig = scat.add(vec3(TURB)).add(vec3(bub)), c = ext.add(vec3(TURB)).add(vec3(bub.mul(0.02)));
      // (with exitSpread the view's way before its first meeting and after it, each by the light that comes from it: what an extinction
      // length's fall leaves, and the share sent on)
      const wOne = SX ? float(1).sub(exp(ext.y.mul(SX.s).negate())) : null, wOn = SX ? float(1).sub(SX.T).mul(float(1).sub(wOne)).mul(SX.met) : null;
      const cosS = SX ? mix(dot(sIn, SX.d0), dot(sIn, dIn), wOn.div(max(wOne.add(wOn), 1e-4))).negate() : dot(sIn.negate(), dIn.negate()).negate();
      // (the water's own scattering by its phase function; the bubbles' with theirs, forward but broader: g 0.85, chosen)
      const phase = waterPhase(cosS).mul(scat.add(vec3(TURB))).add(hgPhase(cosS, 0.85).mul(bub)).div(sig);
      const Lp = min(th, 20);
      const cIn = transport(TURB, bub), sunIn = LV ? exp(transport(TURB, float(0)).mul(sunPath).add(lvM.y).negate()) : exp(cIn.mul(sunPath).negate());
      // the sun's light through the water to the eye, scattered once or many times on the way: by successive orders over
      // the whole path (in toward the path's middle and out along the view), each order's angular spread that of the
      // phase function convolved n times (forwardOrders, daedala/nodes/sea; checked against a photon count, 5 to 60
      // degrees, 0.5 to 4 m), absorbed along the path; o.orders: false keeps single scattering along the view alone
      const scattered = o.orders === false
        ? env.sunColor.mul(Tin).mul(phase).mul(sig).mul(vec3(1).sub(exp(c.mul(Lp).negate()))).div(c).mul(sunIn)
        // (the path's length: the sun's way in plus the stretch of the view's way out that the light seen mostly comes from,
        // an extinction length of the view's water at most)
        : env.sunColor.mul(Tin).mul(entered3 ? entered3.x.mul(entered3.y).mul(entered3.z) : float(1)).mul(forwardOrders({ cos: cosS, path: sunPath.add(min(Lp, float(1).div(max(c.y, 0.05)))), absorption: opt.absorption, scatter: scat.add(vec3(TURB)), bubbles: LV ? bub.mul(min(Lp, float(1).div(max(c.y, 0.05)))).div(max(sunPath.add(min(Lp, float(1).div(max(c.y, 0.05)))), 1e-3)) : bub })).mul(LV ? exp(lvM.y.negate()) : float(1));
      // the body's own light (multiple scattering) where the ray goes deep: Rrs of this water (with what the surf carries) times
      // the light reaching it: the sky's, and the sun's over its path in from the wave's lit side (the light comes back from
      // about a diffuse attenuation length in: the sun's path taken at the march's middle point)
      // (the sun's share: its irradiance on the wave's lit side, about half its normal irradiance over a curved back: chosen)
      // (o.bodyView (opt-in): the water's own light as the page's level sea reckons it (sea.js waterLight's bodyView): Rrs
      // counts the way out of a level surface at near-normal incidence, so a slanted look passes (1 - F) / (1 - F(0)) of
      // it, once; and the light on it the sky's and the sun's on a level surface, l_y (1 - F(l_y)), here through the wave
      // (sunIn). Without it the way through the surface was taken twice (Tin Tin), at a low look a tenth of the page's)
      const Ed = LV ? env.ambient.mul(exp(lvM.z.mul(transport(TURB, float(0))).negate())).add(env.sunColor.mul(sunIn).mul(lvM.w.clamp(0, 1))) : o.bodyView ? env.ambient.add(env.sunColor.mul(max(normalize(env.sunDir).y, 0)).mul(float(1).sub(fresnel(max(normalize(env.sunDir).y, 0), ior))).mul(sunIn)) : env.ambient.add(env.sunColor.mul(sunIn).mul(0.5));
      // (o.light: the sky's and the sun's where that light comes from, a level plane's share of the beam its elevation's sine)
      // (bodyView 'level': as sea.js waterLight without its bodyView, Rrs as it is, no slant's transmission at all: the page's
      // own sea's rule, to match it where it is drawn so)
      const body = o.bodyView ? rrsWith(opt, TURB.add(bub)).mul(Ed).mul(deep).mul(o.bodyView === 'level' ? float(1) : Tin.div(1 - fresnelJS(1, ior))) : rrsWith(opt, TURB.add(bub)).mul(Ed).mul(deep).mul(Tin).mul(Tin);
      // aerated water: bubbles scatter, so its optical depth through the path whitens it (lit by the sky and the sun, the
      // part toward the sun brighter: chosen albedo 0.85, a forward lobe)
      // (o.bubbles: the white is what the bubbly water sends back, its diffuse reflectance over the path's optical depth
      // (the path's mean aeration over at most 3 m, and the surface's own over its top 15 cm) by the two-stream model fitted
      // to a photon count for a phase function of g 0.85 (daedala/nodes/spray's puffScatter); what lies beyond loses that
      // share, the rest going on forward)
      // (o.light: the bubbles' own optical depth, added up along the way, each stretch as much as the clear water before it lets back)
      // (o.foamTop (m; opt-in, with bubbles and foam): the air in the water's top foamTop metres is the foam's, handed to the hook as its
      // optical depth (top) and as metres of air (air), and taken out of the water's own white, so each bubble counts once; without it the
      // top 15 cm are added to the white and the foam laid over both)
      const topIn = o.foamTop ? min(float(o.foamTop), th).toVar() : null, cosTop = o.foamTop ? sqrt(float(1).sub(float(1).sub(pow(clamp(abs(dot(Nw, V)), 0, 1), 2)).div(ior * ior))) : null;
      const tau = o.foamTop ? max((LV ? acc.tB : bub.mul(min(th, 3))).sub(scatS.mul(U.bubbleScatter).mul(topIn).div(cosTop)), 0) : (LV ? acc.tB : bub.mul(min(th, 3))).add(scatS.mul(U.bubbleScatter).mul(0.15)), white = o.bubbles ? puffScatter(tau).R : float(1).sub(exp(tau.mul(-0.35)));
      // (o.light: lit where the bubbles are: the sky's light there and the sun's, on a cloud that faces every way (its mean cosine
      // over its lit half, 1/2), the forward lobe as before)
      const sB = LV ? acc.sB.div(max(acc.WB, 1e-6)) : null, kB = LV ? acc.kB.div(max(acc.WB, 1e-6)) : null;
      // (a cloud that begins at the surface is white by its first centimetres, lit as the surface is: the volume's cells, a metre
      // of it, are dark within a few decimetres; so the surface's light for bubbles met within half a cell, the volume's past
      // one and a half)
      // (o.skyOn: asked only where the bubbles send back a thousandth or more)
      const skyS = o.skyOn ? vec3(0).toVar() : env.ambient.mul(skyFoam); if (o.skyOn) { const n = vec3(Nw).toVar(), air = float(aerS).toVar(); If(white.greaterThan(1e-3), () => { skyS.assign(o.skyOn({ normal: n, up: skyFoam, glow: glowFoam, sun: env.sunColor.mul(sunFoam), air })); }); }
      const litS = skyS.mul(1 / Math.PI).add(env.sunColor.mul(sunFoam).mul(max(dot(Nw, normalize(env.sunDir)), 0).mul(1 / Math.PI).add(hgPhase(dot(V.negate(), normalize(env.sunDir)), 0.6).mul(0.35)))).mul(0.85);
      const lit = LV ? mix(litS, env.ambient.mul(kB).mul(1 / Math.PI).add(env.sunColor.mul(sB).mul(float(0.5 / Math.PI).add(hgPhase(dot(V.negate(), normalize(env.sunDir)), 0.6).mul(0.35)))).mul(0.85), smoothstep(LV.cell * 0.5, LV.cell * 1.5, acc.zB.div(max(acc.WB, 1e-6)))) : litS;
      let water = mix(through.add(scattered).add(body), lit, white.mul(0.92)).add((ES ? refl.color.mul(float(1).sub(Tin).div(max(refl.fresnel, 1e-3))) : refl.color).mul(float(1).sub(white.mul(0.7)))).add(glint.mul(float(1).sub(white)));
      // (debug 'exit': at the first way out the share of its light that goes below the level, the share let out, how far in over 10 m; 'leaves': its
      // direction in the box, halved about a half; both at a quarter, for the exposure)
      // (debug 'far': how far off the ray meets the water (m), at full scale)
      // (debug 'facing': the drawn normal's reflected ray's height, its cosine to the eye and its slope, each times 4)
      if (o.debug) water = { sunin: entered3 ?? vec3(1), through, scattered, body, refl: refl.color, glint, white: vec3(white), th: vec3(min(th, 20).div(20)), aer: vec3(aerS), lv: LV ? vec3(exp(lvM.x.mul(-0.2)), exp(lvM.y.negate()), exp(lvM.z.mul(-0.2))) : vec3(0), lit: vec3(lit), flags: vec3(SX ? SX.T : out, opaque.mul(0.5), hit2), far: vec3(hi), normal: Nw.mul(0.5).add(0.5), facing: vec3(reflect(rdw, Nraw).y, dot(Nraw, V), length(Nraw.xz)).mul(4).clamp(0, 1), side: vec3(sideOf(P).div(8), P.x.div(sx), P.z.div(sz)), tir: vec3(select(tir, float(1), float(0))), ...(wayDbg ? { way: wayDbg.mul(0.25) } : {}), ...(SX?.h0 ? { exit: vec3(belowLevel(SX.h0).below, SX.T, SX.s.div(10).min(1)).mul(SX.met).mul(0.25), leaves: SX.dir.mul(0.5).add(0.5).mul(SX.met).mul(0.25) } : {}), ...(way2 ? { cases: (() => {
        // (what the ray did past the first surface, the case with the most of its light: red mostly sent back inside the water at its far
        // side; yellow out into the air and to the sky; orange out and down to the sea past the box; blue out and on to water without
        // foam, white to water with it (aeration over 0.1); magenta out and to a thing in the scene; cyan out, and its steps (either way's, where o.behind.horizon follows two) ran out before
        // it met anything; brown to the bed through the water; purple to a thing in the water; green its steps ran out inside the water;
        // dark blue never out (40 m, or out through the box's side or floor); grey laid over the page's own surface; pink the
        // first march ran out of steps. At a quarter, for the exposure)
        const T1 = SX ? SX.T : float(1), met = SX ? SX.met.greaterThan(0.5) : out.greaterThan(0.5), k = vec3(0).toVar(), C = (a, b, c) => vec3(a, b, c).mul(0.25);
        If(entryDbg.greaterThan(1.5), () => { k.assign(C(1, 0.4, 0.7)); }).ElseIf(faded.greaterThan(0.5), () => { k.assign(C(0.35, 0.35, 0.35)); })
          .ElseIf(met.and(T1.lessThan(0.5)), () => { k.assign(C(1, 0, 0)); })
          .ElseIf(met, () => { k.assign(select(way2.x.greaterThan(0.5), C(0, 1, 1), select(hit2.greaterThan(1.5), C(1, 0, 1), select(hit2.greaterThan(0.5), select(way2.y.greaterThan(0.1), C(1, 1, 1), C(0, 0.25, 1)), select(way2.z.lessThan(0), C(1, 0.45, 0), C(1, 1, 0)))))); })
          .ElseIf(opaque.greaterThan(1.5), () => { k.assign(C(0.45, 0.22, 0.05)); }).ElseIf(opaque.greaterThan(0.5), () => { k.assign(C(0.5, 0, 0.8)); })
          .ElseIf(s.lessThan(999), () => { k.assign(C(0, 1, 0)); }).Else(() => { k.assign(C(0, 0.02, 0.3)); });
        return k;
      })() } : {}) }[o.debug] ?? water;
      // (the foam hook is told how much of the sun's and the sky's light reaches the point through the water about it: inside
      // a tube, under a lip, little of either)
      // (o.crest: a lip's very edge feathers into white water: where the surface curves tighter than a few decimetres'
      // radius (the field's Laplacian, 2 / r for a convex edge: from crest[0] to crest[1] per metre) and the water there
      // runs fast (3 to 8 m/s), it is taken as aerated: the sheet's edge breaks up into drops and air as it thins)
      // (young: how much of that air the edge alone gives, 0..1: water breaking up now, whatever the foam round it)
      let aerS2 = aerS, young = null;
      if (o.crest) {
        const h = voxel * 2, d0 = fastAt(P);
        const lap = fastAt(P.add(vec3(h, 0, 0))).add(fastAt(P.sub(vec3(h, 0, 0)))).add(fastAt(P.add(vec3(0, h, 0)))).add(fastAt(P.sub(vec3(0, h, 0)))).add(fastAt(P.add(vec3(0, 0, h)))).add(fastAt(P.sub(vec3(0, 0, h)))).sub(d0.mul(6)).div(h * h);
        aerS2 = max(aerS, smoothstep(o.crest[0], o.crest[1], lap).mul(smoothstep(3, 8, length(vel))));
        young = aerS2.sub(aerS).div(max(aerS2, 1e-4));
      }
      if (o.moreAir) aerS2 = aerS2.add(o.moreAir({ p: Pw }));
      if (o.foam && !['cases', 'way', 'exit', 'leaves'].includes(o.debug)) { const f = o.foam({ p: Pw, n: Nw, aer: aerS2, vel: dirToWorld(vel), flow: () => dirToWorld(flowOf(P)), tear: () => tearAt(P), before: age => toWorld(carriedBack({ p: P, flow: flowOf, age })), ...(o.foamTop ? { top: scatS.add(aerS2.sub(aerS)).mul(U.bubbleScatter).mul(topIn), air: aerS2.mul(o.bubbles?.voidAt1 ?? 0.1).mul(topIn) } : {}), footprint: hi.mul(pixelAngle).div(max(abs(dot(Nw, rdw)), 0.15)), sunVis: sunFoam, skyVis: skyFoam, ...(o.skyOn ? { glowVis: glowFoam } : {}), ...(young ? { young } : {}) }); water = mix(water, f.color, clamp(f.cover, 0, 1)); }
      // (the depth this pixel writes: the surface's)
      let vz = cameraViewMatrix.mul(vec4(Pw, 1)).z;
      // (over the page's surface: drawn 2 cm in front of it)
      if (join) vz = select(faded.greaterThan(0.5).and(vz.lessThan(sceneZ.add(0.02))), sceneZ.add(0.02), vz);
      res.assign(vec4(water, vz));
      };
      unless(hit.lessThan(0.5), met);
      putOptics(camOptics);
    });
    };
    // (o.hidden (opt-in): (rdw) -> TSL bool, the looks that something drawn over this water afterwards covers wholly: thrown away before anything is worked out for them)
    const own = mine && o.hidden ? mine(rdw).and(o.hidden(rdw).not()) : mine ? mine(rdw) : o.hidden ? o.hidden(rdw).not() : null;
    if (own) If(own, draw).Else(() => { Discard(); }); else draw();
    // (debug 'owner': what drew each pixel: red this water, orange where it is laid over the page's surface, magenta where the
    // ray entered under the surface at the box's side, cyan where it ran out of steps and the last point it reached is drawn)
    if (o.debug === 'owner') return vec4(select(entryDbg.greaterThan(1.5), vec3(0, 1, 1), select(entryDbg.greaterThan(0.5), vec3(1, 0, 1), select(faded.greaterThan(0.5), vec3(1, 0.4, 0), vec3(1, 0, 0)))), res.w);
    return o.debug === 'entry' ? select(entryDbg.greaterThan(0.5), vec4(1, 0, 1, -1), res) : res;
  })();
  const geo = new THREE.BoxGeometry(sx, sy, sz); geo.translate(sx / 2, sy / 2, sz / 2);
  const meshBy = (shade, shape = geo) => {
    const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, transparent: true, depthWrite: true, depthTest: true });
    mat.colorNode = join ? vec4(shade.xyz, sdfA) : shade.xyz;
    mat.depthNode = Fn(builder => (builder.renderer.reversedDepthBuffer ? viewZToReversedPerspectiveDepth(shade.w, cameraNear, cameraFar) : viewZToPerspectiveDepth(shade.w, cameraNear, cameraFar)))();
    mat.fog = false;
    const mesh = new THREE.Mesh(shape, mat);
    if (shape === geo) { mesh.position.set(...box.origin); mesh.rotation.y = yaw; } mesh.renderOrder = 3; mesh.frustumCulled = false;
    return mesh;
  };
  // (o.press.apart: every look is drawn by one of the two; at the very edge by both, 1 cm, where nothing is pressed down and they draw the same: two programs may round a look there each its own way, and leave it to each other)
  const mesh = meshBy(!apart ? shadeBy(o.press ?? null) : shadeBy(null, rdw => { const own = bool(true).toVar(); If(U.apart.greaterThan(0.5), () => { own.assign(o.press.near(cameraPosition, rdw).not()); }); return own; }));
  // (the second one is a box of its own, the unit cube wherever drawPressed puts it: so the rest of the water's box is not gone over a second time only to be thrown away)
  const pressed = apart ? meshBy(shadeBy(o.press, rdw => o.press.near(cameraPosition, rdw, 0.01)), new THREE.BoxGeometry(1, 1, 1).translate(0.5, 0.5, 0.5)) : null, whole = new THREE.Matrix4().makeRotationY(yaw).setPosition(...box.origin).scale(new THREE.Vector3(sx, sy, sz));
  if (pressed) { pressed.visible = false; pressed.matrixAutoUpdate = false; }
  // (o.below (opt-in: { foamThickness: (aer) -> m, foamShare: how much of the field's aeration its foam is drawn by from here, all of it at the box's sides, thing }): this water for a camera in it, as a mesh with a program of its own, so nothing of it is paid
  // for by the view from above; the page shows the one or the other. Every ray starts in the water (the camera's, or one that comes into the box
  // under the page's surface) and goes on to the surface, which is shaded as the page shades its own from below (sea.js seaFromBelow: Snell's window and
  // the mirror round it by the real refraction, the wind's ripples on it, the foam's lit underside); where it meets the bed first, or nothing,
  // nothing is drawn (the scene's own ground stands there). Along the box's sides it fades in over the page's surface as from above)
  const under = o.below ? (() => {
    const alpha = property('float', 'sdfBelowA');
    const look = Fn(() => {
      const ro = toBox(cameraPosition), rdw = normalize(positionWorld.sub(cameraPosition)), rd = dirToBox(rdw), inv = vec3(1).div(select(abs(rd).lessThan(1e-6), vec3(1e-6), rd));
      const t0 = vec3(0).sub(ro).mul(inv), t1 = size.sub(ro).mul(inv), tn = max(max(min(t0.x, t1.x), min(t0.y, t1.y)), min(t0.z, t1.z)).max(0), tf = min(min(max(t0.x, t1.x), max(t0.y, t1.y)), max(t0.z, t1.z));
      const sceneZ = sceneZAt(screenUV), tScene = sceneZ.div(min(cameraViewMatrix.mul(vec4(rdw, 0)).z, -1e-4)), tEnd = join ? min(tf, tScene.add(min(float(0.3).div(max(abs(rdw.y), 0.02)), 20))) : min(tf, tScene);
      alpha.assign(1);
      const q0 = ro.add(rd.mul(tn)), seen = vec4(0).toVar();
      unless(tn.greaterThanEqual(tEnd).or(inside(q0).not()).or(sdfAt(q0).greaterThanEqual(0)), () => {
      const u = tn.toVar(), last = tn.toVar(), met = float(0).toVar();
      Loop(steps, () => {
        const q = ro.add(rd.mul(u)).toVar(), d = sdfAt(q).toVar();
        If(d.greaterThan(-voxel * 0.04), () => { met.assign(1); Break(); });
        last.assign(u); u.addAssign(max(stepFrom(q, d), u.mul(pixelAngle)));
        If(u.greaterThan(tEnd), () => { Break(); });
      });
      unless(met.lessThan(0.5), () => {
      const lo = last.toVar(), hi = u.toVar();
      Loop(6, () => { const m = lo.add(hi).mul(0.5); If(sdfAt(ro.add(rd.mul(m))).greaterThan(-voxel * 0.04), () => { hi.assign(m); }).Else(() => { lo.assign(m); }); });
      const P = ro.add(rd.mul(hi)).toVar(), Pw = toWorld(P).toVar();
      // (the field reads air under the bed too: that end of the water is no surface. It faces down, within two voxels of the bed, the scene's
      // own ground no more than 3 m on (chosen): a pocket of air that comes down near the bed has more water behind it)
      const g0 = gradAt(P).toVar();
      unless(o.bedHeight ? Pw.y.lessThan(o.bedHeight(Pw.xz).add(voxel * 2)).and(g0.y.lessThan(0)).and(tScene.sub(hi).lessThan(3)) : bool(false), () => {
      setOptics(Pw);
      const fp = hi.mul(pixelAngle), N0 = shadeNormal(P, g0, fp.div(0.15)).toVar(), cosV = max(abs(dot(dirToWorld(N0), rdw)), o.chopMinCos ?? 0.15), foot = fp.div(cosV).toVar();
      // (o.below.carry: { time, cycle }: the ripples ride with the water: two copies of their pattern, each laid once and carried along the water's own way, one coming in as the
      // other goes (foam.js laceCopies, the foam's own), divided by the root of the sum of their weights' squares, which keeps the slopes' variance. Left where they are in the
      // box, a face the water runs up at metres a second ran through them, and they cut the window's edge anew in every picture)
      const places = o.below.carry ? laceCopies(o.below.carry.time, o.below.carry.cycle).map(c => ({ q: P.toVar(), w: c.w.toVar(), age: c.age.toVar() })) : null;
      if (places) for (const c of places) c.q.assign(carriedBack({ p: P, flow: flowOf, age: c.age }));
      let N = N0, V2 = variance;
      if (o.chop) { const face = q => chopOnFace(o.chop, { normal: N0, place: q, level: toWorld(q).xz, turn: dirToBox, footprint: foot }); let cs;
        if (places) { const S = vec3(0).toVar(), V = vec2(0).toVar(), W = float(0).toVar(); for (const { q, w } of places) { const c = face(q), w2 = w.mul(w); S.addAssign(c.slope.mul(w)); V.addAssign(c.variance.mul(w2)); W.addAssign(w2); } cs = { slope: S.div(sqrt(W)), variance: V.div(W) }; } else cs = face(P);
        N = normalize(N0.sub(cs.slope)); V2 = slopes.exact ? undrawnSlopes(slopes, cs.variance) : max(vec2(cm.up, cm.cross).sub(vec2(...chopAll).sub(cs.variance)), vec2(cm.up * 0.2, cm.cross * 0.2)); }
      const Nw = dirToWorld(N).toVar(), aer = aerAt(P).mul(o.below.foamShare != null ? (join ? mix(float(1), float(o.below.foamShare), easeW(P)) : o.below.foamShare) : 1).toVar();
      let foam = null;
      if (o.foam) { const f = o.foam({ p: Pw, n: Nw, aer, vel: dirToWorld(velAt(P)), flow: () => dirToWorld(flowOf(P)), tear: () => tearAt(P), before: (age, j = null) => toWorld(places && j !== null ? places[j].q : carriedBack({ p: P, flow: flowOf, age })), footprint: foot, below: true }); foam = { cover: f.cover, thickness: (o.below.foamThickness ?? (a => a.add(0.05)))(aer) }; }
      const c = seaFromBelow({ normal: Nw, view: rdw.negate(), sunDir: env.sunDir, sunColor: env.sunColor, ambient: env.ambient, sky: env.sky, envMap: env.envMap ?? null, variance: V2, spread: !!o.below.spread, medium, optics: opt, foam: o.debug === 'nofoam' ? null : foam, ior }).toVar();
      let vz = cameraViewMatrix.mul(vec4(Pw, 1)).z;
      if (join) {
        // (thing(p) -> bool: whether something of the page's stands at p, a board afloat: within 0.3 m of the surface's height it passed
        // for the surface itself, and the water was drawn over it. No distance alone tells the two apart: at 0.1 m the surface was missed in places)
        const Pg = cameraPosition.add(rdw.mul(tScene)), over = onPage(Pg).and(o.below.thing ? o.below.thing(Pg).not() : bool(true)).and(abs(Pw.y.sub(Pg.y)).lessThan(0.3)).toVar();
        If(over, () => { alpha.assign(smoothstep(0, join.overlap, sideOf(P)).mul(smoothstep(0, JOIN_T, U.hostW))); });
        vz = select(over.and(vz.lessThan(sceneZ.add(0.02))), sceneZ.add(0.02), vz);
      }
      seen.assign(vec4(c, vz));
      }); }); });
      return seen;
    })();
    const m = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, transparent: true, depthWrite: true, depthTest: true });
    m.colorNode = vec4(look.xyz, alpha); m.fog = false;
    m.depthNode = Fn(builder => (builder.renderer.reversedDepthBuffer ? viewZToReversedPerspectiveDepth(look.w, cameraNear, cameraFar) : viewZToPerspectiveDepth(look.w, cameraNear, cameraFar)))();
    const k = new THREE.Mesh(geo, m); k.position.copy(mesh.position); k.rotation.copy(mesh.rotation); k.renderOrder = 3; k.frustumCulled = false;
    return k;
  })() : null;
  const start = SB ? (() => {
    const scene = new THREE.Scene(), m = new THREE.Mesh(geo, SB.mat), was = new THREE.Color(); m.position.copy(mesh.position); m.rotation.copy(mesh.rotation); m.frustumCulled = false; scene.add(m);
    return {
      target: SB.target,
      render(renderer, camera, w, h) {
        SB.target.setSize(Math.max(1, Math.ceil(w / SB.n)), Math.max(1, Math.ceil(h / SB.n)));
        const T = renderer.getRenderTarget(), M = renderer.getMRT(), a = renderer.getClearAlpha(); renderer.getClearColor(was);
        renderer.setMRT(null); renderer.setRenderTarget(SB.target); renderer.setClearColor(0, 0); renderer.render(scene, camera);
        renderer.setRenderTarget(T); renderer.setMRT(M); renderer.setClearColor(was, a);
      },
    };
  })() : null;
  // the light a world point receives along a direction through this water (vec3, 1 outside the box or with no water on
  // the way): for the sea floor's sunlight under a breaking wave, and the like
  const lightThrough = (pw, dw, n = 24, far = 24) => {
    const q = toBox(pw), inBox = inside(q);
    const w = o.ocean ? clamp(o.ocean.weight(pw), 0, 1) : float(0), e0 = optMid ? mix(optReef.extinction, optMid.extinction, clamp(o.ocean.mid.weight(pw), 0, 1)) : optReef.extinction, e = o.ocean ? mix(e0, optOcean.extinction, w) : e0;
    return select(inBox, exp(e.add(vec3(U.turbid.mul(float(1).sub(w)))).mul(waterAlong(q, dirToBox(normalize(dw)), n, far)).negate()), vec3(1));
  };
  // the field's signed distance at a world point (TSL, m; +band outside the box): where a page's own surface lies off this one
  const distanceAt = pw => { const q = toBox(pw); return select(inside(q), sdfAt(q), float(band)); };
  // whether a world point (xz) lies over the box, more than `margin` m in from its sides (TSL: 1 or 0): where a page's own
  // water surface gives way to this one
  const footprint = (xz, margin = 0) => { const q = toBox(vec3(xz.x, 0, xz.y)); return select(q.x.greaterThan(margin).and(q.z.greaterThan(margin)).and(q.x.lessThan(sx - margin)).and(q.z.lessThan(sz - margin)), float(1), float(0)); };
  // whether a world point is in this water (TSL: 1 or 0): a camera under a lip, a check
  const inWater = pw => { const q = toBox(pw); return select(inside(q).and(sdfAt(q).lessThan(0)), float(1), float(0)); };
  return {
    mesh, below: under, pressed, U, box, lightThrough, start,
    /** o.press.apart: whether the looks that come near the pressed water are drawn by `pressed`; else by `mesh`, as the run has the water there. on: true, or better the way (Matrix4) of the unit cube, 0 to 1 each way, to
     *  a box in the world that all the looks `near` lets through (0.01 further out) go through, its far faces no nearer than the camera draws: nothing beside it is drawn a second time. */
    drawPressed(on) { if (pressed) { U.apart.value = on ? 1 : 0; pressed.visible = !!on; if (on) { pressed.matrix.copy(on.isMatrix4 ? on : whole); pressed.matrixWorldNeedsUpdate = true; } } },
    /** The field itself for a page's own shading of it (TSL, points in the box's frame, m from its corner): both(q) -> vec2(the distance as
     *  drawn, the aeration as the bubbles scatter it), fast(q) the distance, vel(q) the water's velocity (m/s, the box's frame; none in the air), toBox and dirToBox from the world; for checks, what the
     *  eye's ray meets: distance(q) (joined to the page's height), drawn(q) (that with chopDisplace's waves on it), aeration(q); near(q), page(q) the distances o.startBlocks goes by: the run's, to the page's height. */
    field: { both: bothAt, fast: fastAt, each: eachOf, distance: sdfAt, drawn: q => (chopD ? chopD(q, sdfAt(q)) : sdfAt(q)), aeration: aerAt, vel: velAt, near: nearOf, page: join ? hostD : null, toBox, dirToBox, toWorld, inside, size: [sx, sy, sz], band, voxel },
    /** o.light: the light volume brought to the frames and the sun as set (once a frame, before the draw). */
    light(renderer) { if (LV) renderer.compute(LV.pass); }, lightVolume: LV, inWater, footprint, distanceAt,
    /** The frames drawn: A and B (their fields replace the pair given), blend 0..1, and how far each is carried (s). */
    setFrames({ blend = 0, tauA = 0, tauB = 0, peelA = 0, peelB = 0, inset: I = null } = {}) {
      U.blend.value = blend; U.tauA.value = tauA; U.tauB.value = tauB; U.peelA.value = peelA; U.peelB.value = peelB;
      const on = !!(I && o.inset), pk = o.peel ? 1 : 0;
      U.inOn.value = on ? 1 : 0;
      let margin = pk * Math.max(Math.abs(peelA), Math.abs(peelB));
      if (on) {
        const { blend: b = 0, tauA: a = 0, tauB: c = 0, peelA: pA = 0, peelB: pB = 0, x0A, x0B } = I;
        // (an x0 of null: that member is the base's own frame in its slot (a merged stream: the finer run's frames only
        // between the base's times), read where the base pair reads it, over the whole box)
        U.inBlend.value = b; U.inTauA.value = a; U.inTauB.value = c; U.inPeelA.value = pA; U.inPeelB.value = pB; U.inX0A.value = x0A ?? R0; U.inX0B.value = x0B ?? R0;
        // (the window: where both frames, each moved by its peel, cover the point, a voxel in from their edges for the
        // filter's reach)
        const fromA = x0A == null ? -Infinity : x0A + pk * pA, fromB = x0B == null ? -Infinity : x0B - pk * pB;
        const toA = x0A == null ? Infinity : fromA + o.inset.width, toB = x0B == null ? Infinity : fromB + o.inset.width;
        U.inLo.value = Math.max(fromA, fromB) + voxel; U.inHi.value = Math.min(toA, toB) - voxel;
        if (!(Number.isFinite(U.inLo.value) && Number.isFinite(U.inHi.value))) U.inOn.value = 0;
        margin = Math.max(margin, pk * Math.abs(pA), pk * Math.abs(pB));
      }
      U.coarseMargin.value = margin;
    },
  };
}
