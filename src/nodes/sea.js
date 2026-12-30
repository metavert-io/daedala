// The sea's surface for a page (three.js TSL; browser-safe: import from 'daedala/nodes/sea'): how light leaves an ocean or
// surf surface toward an eye, from the physics of each part, so a frame can be judged against photographs of real water.
//
// Reflection. Water reflects by Fresnel's law for an unpolarised dielectric (exact, not Schlick's fit: at a low sun the
// glitter path and the sky's reflection near the horizon are where the two differ). A pixel of sea far off covers many
// waves too small to draw: their slopes are a distribution about the drawn normal, Gaussian with the mean square slopes Cox
// and Munk measured from photographs of the sun's glitter (1954: clean surface, along the wind 3.16e-3 U, across it
// 0.003 + 1.92e-3 U, U the wind 12.5 m up in m/s). The sun's reflection is the share of facets tilted to mirror it, so its
// radiance is E F(v.h) p(slope of h) / (4 (n.v) (n.h)^4) with Smith's masking at grazing angles (Bruneton, Neyret and
// Holzschuch 2010, "Real-time Realistic Ocean Lighting using Seamless Transitions from Geometry to BRDF", Computer Graphics
// Forum 29(2)): near the camera, where the waves are drawn, the glitter breaks into separate glints; far off, the same law
// over the unresolved slopes draws the smooth glitter path to the sun, with no change of method between. The sky's
// reflection is averaged over the same slopes (a few taps across the distribution), so the horizon's reflection softens
// and dims as the real one does.
//
// The water's own light. Light refracted into the water is absorbed and scattered by wavelength (daedala/solvers/medium:
// the spectral optics of pure water, plankton, dissolved matter and particles), so what comes back depends on the path the
// light crosses. Three parts:
//   - the body: deep water's own colour, daylight scattered back up (the medium's body());
//   - through: where the water is thin, a crest, a pitching lip, a curling sheet, the refracted view ray comes out of the
//     back of the water into the sky or the sun behind it: the eye sees that light dimmed by Beer-Lambert over the path it
//     crossed (the medium's beam(): reds first, so a thin lip is pale gold-green, a thicker one turquoise, a thick one
//     dark), at Fresnel's transmission in and out;
//   - scattered sun: sunlight that entered the water and is scattered toward the eye on the way, by the water and by what
//     the surf has stirred into it (bubbles and sand: a scattering coefficient per metre, `turbid`), with the forward-
//     peaked phase of particles and bubbles (Henyey-Greenstein): the glow of a lip lit from behind, gold where the sun
//     comes through.
// The path through the water is a thickness: given (a liquid's screen-space thickness), or found by marching the refracted
// view ray through a height field (thicknessInHeightfield) for a sea drawn as heights.
//
// Wind chop drawn as FFT cascades (daedala/solvers/windwaves) can only be drawn where a pixel resolves its waves: further
// off, each cascade is faded out over the distance where its waves fall under two pixels, and its slopes' variance moves
// into the unresolved distribution instead (chopSlope), so the sea's roughness, its glitter and its brightness are the
// same seen near and far, and nothing aliases.
//
// ---- plain JS (for checks and CPU-side colours)
// SEA_IOR                        refractive index of sea water at 550 nm (1.34: 35 psu, 20 C)
// fresnelJS(cosI, ior)            unpolarised reflectance, air to water (or water to air for ior < 1)
// slopeAccount(env, chop)         a windy sea's slopes in one account: measured, drawn by the chop, left to the shading; undrawnSlopes (TSL)
//                                 what is left at a pixel; slopeShare, spectrumSlopes: which waves carry them (solvers/slopes.js)
// coxMunk(wind)                   { up, cross, total }: mean square slopes of a clean sea for a wind (m/s)
// slopePdfJS(zu, zc, vu, vc)      the Gaussian density of the slopes (along, across the wind)
// glitterJS({ normal, view, sun, wind: [x, z], variance: [vu, vc], ior })  the sun's reflection per unit of its irradiance
//                                 (sr^-1): radiance = E_sun x this
// maskingJS(cosV, variance)       Smith's masking for the Gaussian slopes (Lambda; 0 seen from overhead)
// visibleWeightJS({ normal, view, variance: [along, across], wind: [x, z] })  a drawn facet's weight among the visible
//                                 normals over a level surface (see visibleWeight): 1 on average over the slopes
// hgPhaseJS(cos, g)               Henyey-Greenstein's phase function (sr^-1)
// cascadeSlopeVariance(modes)     per cascade of daedala/solvers/windwaves (its .modes): [{ up, cross }] mean square slopes
//
// ---- TSL
// fresnel(cosI, ior)                                  -> float
// sunGlitter({ normal, view, sunDir, wind, variance, ior }) -> float: per unit of the sun's irradiance (multiply by its
//   colour x intensity, the DirectionalLight's); wind: vec2 unit (world x, z), variance: vec2 (along, across the wind)
// skyReflection({ normal, view, sky, wind, variance, ior, taps, envMap, raise? }) -> { color, fresnel }: the sky (sky(dir) -> vec3)
//   reflected, averaged over the unresolved slopes (taps across them; or one read of a prefiltered environment map, envMap,
//   three's PMREM of the same sky, blurred by the slopes' spread: far cheaper); a ray reflected under the horizon is lifted to it
// chopSlope(chop, xz, footprint, spacing?) -> { slope: vec2, variance: vec2 }: a windwaves' cascades' slope at a world point,
//   each faded where the pixel's footprint (m) cannot resolve it, and the faded slopes' variance (along, across its wind);
//   with spacing (m, opt-in: the mesh's vertex spacing) also slopeBelow and varianceBelow, those finer than that mesh's shape
// visibleWeight({ normal, geometric, view, variance, wind }) -> float: Smith's masking of a drawn facet finer than the shape
// smithLambda(cosV, variance) -> float: Smith's Lambda for Gaussian slopes
// thicknessInHeightfield({ height, origin, dir, steps, length }) -> float: how far a ray inside the water (origin under the
//   surface, dir) runs before it leaves through the surface height(xz) (TSL world height) (length if it never does)
// hgPhase(cos, g) -> float
// waterLight({ normal, view, sunDir, sunColor, sky, medium, optics, thickness, turbid, phaseG, ambient, behind, ior }) -> { color,
//   through, scattered, body }: the light leaving the water toward the eye (refraction's share, before Fresnel's
//   reflection is added): body for deep water, the light through thin water and the sun scattered in it. thickness: the
//   path the refracted view ray crosses (m; large for deep water); behind: what that ray sees when it leaves (default the
//   sky toward it); ambient: the sky's light on a level surface; leaves (opt-in): the share of its light the surface lets out toward
//   the eye, in place of what Fresnel's law gives for this one facet.
// skyShare({ normal, view, variance, skyline, ior }) -> { share, raise, mirrored }: how much of the light a surface mirrors is the sky's, past something that stands behind it as high as `skyline`
//   (rad over the level, along the mirrored ray's way over the ground), over the slopes too small to draw; and by how much higher that sky stands, in the mean, than all it would mirror with
//   nothing there (rad; for skyReflection's `raise`); mirrored: Fresnel's share, the mean over those slopes. skyShareJS({ up, skyline, cos, variance, ior }) the same in numbers (up: the mirrored ray's rise over the level, rad; cos: of the look to the
//   drawn normal)
// waveFace({ optics, turbid, ambient, sunColor }) -> vec3: the light of a wave's own water, as the water before it mirrors it
// seaSurface({ position, normal, view?, sunDir, sunColor, sky, medium, wind, variance, thickness, turbid, phaseG, ambient,
//   behind, foam, ior, below?, beyond? }) -> vec3: reflection + the water's own light, mixed with foam ({ cover, color }) where given;
//   below (opt-in): { normal, variance, facet? } of the shape under slopes finer than it, for Smith's masking of them (facet: the
//   drawn normal as far as it is to be weighted, where the caller has slopes on it that are not: normal itself by default);
//   beyond (opt-in): { skyline (rad), weight (0..1), light (vec3, waveFace's if not given) }: a wave stands behind this water, and hides that much of the sky it mirrors.
import { Fn, int, uint, float, vec2, vec3, vec4, ivec2, ivec3, uvec3, max, min, abs, sqrt, exp, pow, mix, dot, normalize, reflect, refract, select, clamp, smoothstep, length, asin, cos, step, Loop, If, cameraPosition, positionWorld, texture, sin, floor, log, pmremTexture } from 'three/tsl';
import { rgbOf } from '../solvers/medium.js';
import { coxMunk, slopeShare, spectrumSlopes } from '../solvers/slopes.js';
export { coxMunk, slopeShare, spectrumSlopes };

export const SEA_IOR = 1.34;
const node = v => (typeof v === 'number' ? float(v) : v);
// (a floor on the unresolved slopes' variance: a mirror-flat sea still reflects the sun's disc, half a degree across,
// so its image is never narrower than the disc's own spread: (0.0047 rad)^2 x 2, chosen a little above it)
const MIN_VARIANCE = 6e-5;

// ---- plain JS
export function fresnelJS(cosI, ior = SEA_IOR) {
  const c = Math.min(Math.max(cosI, 0), 1), s2 = (1 - c * c) / (ior * ior);
  if (s2 >= 1) return 1;
  const ct = Math.sqrt(1 - s2), rs = (c - ior * ct) / (c + ior * ct), rp = (ior * c - ct) / (ior * c + ct);
  return (rs * rs + rp * rp) / 2;
}
const belowJS = x => erfcJS(-x * Math.SQRT1_2) / 2;
// The sky a sea mirrors with a wave standing behind it. The mirrored rays spread by twice the slopes too small to draw, and at a low look they do not stand about the drawn facet's own:
// the slopes that lean toward the eye show more of themselves. Slopes x toward the eye, of standard deviation s an axis (Gaussian), t the tangent of the look's angle over the drawn
// surface: each counts by its area turned to the eye, t + x where that is over 0, and by what it mirrors. The more a slope leans to the eye the less it mirrors: over these slopes the logarithm
// of Fresnel's share falls nearly straight, by k a unit of slope (taken over the slopes seen: m + - w / 2, m their mean and w their spread, m = s^2 P / (t P + s p), w^2 = s^2 (t P + 2 s p) /
// (t P + s p) - m^2, P and p the normal law's share below t / s and its density there). A Gaussian times exp(-k x) is the same Gaussian moved to u = -k s^2, so the light mirrored by the slopes past
// x is n(x) = (t + u) P(z) + s p(z), z = (u - x) / s, and the sum of the slopes themselves in it t e + (u^2 + s^2) P(z) + s p(z) (x + u), e = u P(z) + s p(z). A slope x throws the ray up by 2 x; the
// slopes across the look lower it, by 2 cos s^2 over cos(up) in the mean. A ray that starts below the level is thrown up off the water before it: what would go under it by an angle goes as far over it.
// The share is what lies over the skyline of all of that: all of it where nothing stands there. A wave hides the low sky, near the horizon, first: `raise` is how much higher the light past
// it comes from, in the mean.
// `mirrored` is what those slopes mirror together, the mean of Fresnel's share over them: sqrt(F F') exp(u (u / 2 - m) / s^2) n(-t) / (t P + s p), F and F' the share at m - + w / 2. A crest a pixel wide seen
// edge-on mirrors nearly all by its drawn facet alone, 0.95 at half a degree; with s 0.08 of ripples on it 0.56, and the water under it shows eight times as much.
// With s 0.08 the middle of the mirrored light stands 6 degrees over the drawn facet's own ray at a look of 3 degrees and 2 over it at 8, and past a line at 10 degrees it comes from 6 higher still.
// Held to a count over the slopes, with Fresnel's share of each, in the test.
const densityJS = x => Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI);
export function skyShareJS({ up, skyline, cos, variance, ior = SEA_IOR }) {
  const c = Math.min(Math.max(cos, 1e-3), 0.9999), t = c / Math.sqrt(1 - c * c), s2 = Math.max(variance, MIN_VARIANCE), s = Math.sqrt(s2), P = belowJS(t / s), p = densityJS(t / s);
  const D = t * P + s * p, m = s2 * P / D, w = Math.sqrt(Math.max(s2 * (t * P + 2 * s * p) / D - m * m, 1e-8));
  const F = x => fresnelJS((t + x) / Math.sqrt((1 + t * t) * (1 + x * x)), ior), f0 = F(Math.max(m - w / 2, 1e-3 - t)), f1 = F(m + w / 2), u = -Math.log(f0 / f1) / w * s2;
  const past = from => { const x = Math.max(from, -t), z = (u - x) / s, b = belowJS(z), q = s * densityJS(z), e = u * b + q; return [t * b + e, t * e + (u * u + s2) * b + q * (x + u)]; };
  const r = up - 2 * c * s2 / Math.max(Math.cos(up), 0.3), line = Math.max(skyline, 0), [all, sum] = past(-t), [a0, a1] = past((line - r) / 2), [g0, g1] = past((-line - r) / 2), [o0, o1] = past(-r / 2);
  const over = a0 + all - g0, high = r * (a0 + g0 - all) + 2 * (a1 + g1 - sum), bare = (r * (2 * o0 - all) + 2 * (2 * o1 - sum)) / all;
  return { share: over / all, raise: Math.min(Math.max(high / Math.max(over, 1e-7) - bare, 0), 1.2), mirrored: Math.sqrt(f0 * f1) * Math.exp(u * (u / 2 - m) / s2) * all / D };
}
// What one sees of a surface with slopes too small to draw is not its drawn facet. Of slopes x along the look (Gaussian, of variance s^2 that way) each shows its area turned to the eye, t + x, so those that lean to the eye show the most: m in the mean,
// spread about that by w, skewed (t, m, w as above). At a look of 2 degrees over a sea in a 7 m/s wind they mirror .36 of the light where a level sea would mirror .80, and the sky 4 to 45 degrees up, not 2; and a slope across the look turns the ray
// aside by twice itself times the sine of the look on it only: what is mirrored is a streak, tall and narrow. The drawn facet, with a blur alike all round, gave 1.6 to 2.8 times too much light at looks of .3 to 2 degrees: a sea as bright as the sky over it.
// seenFacetsJS({ cos (of the look to the drawn normal), along, across (the slopes' variances along and across the look), ior }) -> three facets in its stead, each { share, F (Fresnel's, at its own angle), turn (rad: how far its ray stands over the drawn
//   facet's), blur (the variance, an axis, of the slopes a read there is to be blurred by: those across the look alone; the little of it that falls along the look is taken out of the three's distance) }
// They stand at m + z w, z the nodes of the Gauss rule for the weight (t + x)+ N(x; 0, s^2), whose first six moments they keep: from -1.10, .43, 2.46 for a look along the surface (Rayleigh's distribution) to -sqrt 3, 0, sqrt 3 for one down on it (Gauss's); in between by a
// fitted form of t / s, within .002; the shares follow from the first three moments. (Set evenly about the mean, 2/3 and twice 1/6, they stepped over a low sun's glow: a fifth too dark toward it.)
const NODES = { end: [-Math.sqrt(3), 0, Math.sqrt(3)], k: [[0.6334, 0.4306, 0.7288], [0.035, 0.0097, 0.0735], [0.2136, 0.2806, 0.4747], [0.2338, 0.2629, 0.3462], [-0.0995, -0.1019, -0.0857], [0.0562, 0.062, 0.0855]] };
export function lobeNodesJS(a) {
  const { end, k } = NODES, z = end.map((e, i) => e + k[0][i] * (1 + k[1][i] * a) / (1 + a * (k[2][i] + a * (k[3][i] + a * (k[4][i] + a * k[5][i]))))), g = (i, j, l) => (1 + z[j] * z[l]) / ((z[i] - z[j]) * (z[i] - z[l]));
  return { z, share: [g(0, 1, 2), g(1, 0, 2), g(2, 0, 1)] };
}
export function seenFacetsJS({ cos, along, across, ior = SEA_IOR }) {
  const c = Math.min(Math.max(cos, 1e-3), 0.9999), t = c / Math.sqrt(1 - c * c), s2 = Math.max(along, MIN_VARIANCE), s = Math.sqrt(s2), P = belowJS(t / s), p = s * densityJS(t / s), D = t * P + p, m = s2 * P / D, w2 = Math.max(s2 * (t * P + 2 * p) / D - m * m, 1e-8), { z, share } = lobeNodesJS(t / s);
  return z.map((q, i) => { const x = m + q * Math.sqrt(w2), ck = Math.max((t + x) / Math.sqrt((1 + t * t) * (1 + x * x)), 1e-3), blur = Math.max(across, MIN_VARIANCE) * ck * ck; return { share: share[i], F: fresnelJS(ck, ior), turn: 2 * Math.atan(m + q * Math.sqrt(Math.max(w2 - blur, 0))), blur }; });
}
// The sky is asked twice for the three: seenReadsJS(the facets) -> two { F (the share of the light each mirrors), turn, rough }, at the nodes that keep the first four moments of the three's light, each facet weighed by what it mirrors (Gauss's rule once more).
// One blur does for both, the facets' own in the mean, as rough as the GGX lobe that sends half of its light as near as the slopes do (alpha^2 = 2 ln 2 v: it has no mean square to set beside theirs). Over 120 looks of 1 to 30 degrees, all round a sun
// 7.5 degrees up and with the map's own levels, the light is within 6 % of the count's (rms; three reads 7 %).
export function seenReadsJS(facets) {
  const w = facets.map(f => f.share * f.F), W = w[0] + w[1] + w[2], mean = g => facets.reduce((a, f, i) => a + w[i] * g(Math.tan(f.turn / 2), f), 0) / W, m = mean(x => x), v = Math.max(mean(x => (x - m) ** 2), 1e-8), b = mean(x => (x - m) ** 3) / v / 2, r = Math.sqrt(b * b + v), rough = Math.min((2 * Math.LN2 * mean((x, f) => f.blur)) ** 0.25, 1);
  return [{ F: W * (r + b) / (2 * r), turn: 2 * Math.atan(m + b - r), rough }, { F: W * (r - b) / (2 * r), turn: 2 * Math.atan(m + b + r), rough }];
}
// Each read stands for its part of the lobe: half of the light's spread lies between the two parts, half within each (chosen; with anything from none to .8 between them a wave's share is as near to what rays sent from there meet).
// partsJS(their rays' heights (rad over the level), their F) -> { rise (each part's mean height), spread (of each) }
export function partsJS(rises, F) {
  const g = F[0] / (F[0] + F[1]), mid = g * rises[0] + (1 - g) * rises[1];
  return { rise: rises.map(r => mid + (r - mid) * Math.SQRT1_2), spread: Math.max(Math.sqrt(g * (1 - g)) * Math.abs(rises[1] - rises[0]) * Math.SQRT1_2, 0.01) };
}
// Before something as high as `line` (rad over the level: a wave stands there), the part in the mean `rise` up and spread by `spread`, its read's ray `ray` up: overLineJS -> { share: how much of it passes over the line, read: how high (rad) the sky is to be
// read for that part, gain: its light to that read's }. What goes under the level is turned up off the water between and passes over the line too, if it goes down as steeply, mirrored once more by Fresnel's share: so the part is read higher than the ray by how
// much its mean is raised, away from the level (a ray that goes down reads the map's low half, where that second mirror is counted already), and the gain, once the read has left the level, is the light of both ways, up and down, to the read one's: without it a
// ripple's side just off the level had an edge
export function overLineJS({ rise, spread, line, ray = rise, ior = SEA_IOR }) {
  const at = l => { const a = (rise - l) / spread, b = -(rise + l) / spread, A = belowJS(a), B = belowJS(b); return [A + B, rise * (A - B) + spread * (densityJS(a) + densityJS(b)), A]; }, [o, h, A] = at(Math.max(line, 0)), raise = o > 1e-5 ? Math.max(h / o - at(0)[1], 0) : 0;
  const up = Math.abs(ray) + raise, again = fresnelJS(Math.max(Math.sin(Math.min(up, 1.5)), 0.02), ior), both = o > 1e-5 ? (A + (o - A) * again) / o : 1;
  return { share: Math.min(o, 1), read: ray < 0 ? -up : up, gain: 1 + (both / (ray < 0 ? again : 1) - 1) * Math.min(raise / (0.5 * spread), 1) };
}
export const slopePdfJS = (zu, zc, vu, vc) => Math.exp(-0.5 * (zu * zu / vu + zc * zc / vc)) / (2 * Math.PI * Math.sqrt(vu * vc));
// Smith's Lambda for a Gaussian slope distribution of variance v seen at cos theta: (e^-nu^2 / (nu sqrt pi) - erfc nu) / 2,
// nu = cot theta / sqrt(2 v)
const erfcJS = x => { const t = 1 / (1 + 0.5 * Math.abs(x)), y = t * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))))); return x >= 0 ? y : 2 - y; };
export function maskingJS(cosV, variance) {
  const c = Math.min(Math.max(cosV, 1e-4), 1), nu = c / Math.sqrt(1 - c * c) / Math.sqrt(2 * variance);
  if (nu > 8) return 0;
  return Math.max(0, (Math.exp(-nu * nu) / (nu * Math.sqrt(Math.PI)) - erfcJS(nu)) / 2);
}
export const hgPhaseJS = (c, g) => (1 - g * g) / (4 * Math.PI * Math.pow(1 + g * g - 2 * g * c, 1.5));
const norm3 = v => { const l = Math.hypot(...v); return v.map(a => a / l); };
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** The sun's reflection, per unit of its irradiance: F(v.h) p(slope of h) / (4 (n.v) (n.h)^4), masked (Bruneton et al. 2010). */
export function glitterJS({ normal = [0, 1, 0], view, sun, wind = [1, 0], variance, ior = SEA_IOR }) {
  const n = norm3(normal), v = norm3(view), l = norm3(sun), h = norm3([v[0] + l[0], v[1] + l[1], v[2] + l[2]]);
  const nv = dot3(n, v), nl = dot3(n, l), nh = dot3(n, h);
  if (nv <= 0 || nl <= 0 || nh <= 0) return 0;
  // (the wind's direction laid in the plane of n, and the one across it)
  const w0 = [wind[0], 0, wind[1]], tu = norm3(w0.map((a, i) => a - n[i] * dot3(w0, n))), tc = [n[1] * tu[2] - n[2] * tu[1], n[2] * tu[0] - n[0] * tu[2], n[0] * tu[1] - n[1] * tu[0]];
  const zu = -dot3(h, tu) / nh, zc = -dot3(h, tc) / nh, [vu, vc] = variance.map(x => Math.max(x, MIN_VARIANCE));
  const vt = (vu + vc) / 2, G = 1 / (1 + maskingJS(nv, vt) + maskingJS(nl, vt));
  return fresnelJS(dot3(v, h), ior) * slopePdfJS(zu, zc, vu, vc) * G / (4 * nv * nh ** 4);
}
/** The mean square slopes each cascade of a daedala/solvers/windwaves sea carries (its .modes): [{ up, cross }] along and
 *  across its wind. Each mode's variance is 2 |h0|^2 (h0 and its pair conj h0(-k)), its slope's k^2 times that. read: as a bilinear
 *  read between the texels shows them, (2 + cos k a) / 3 of a wave's variance along each side of the texel (a its width), on average over
 *  the places read: a wave three texels long loses half. */
export function cascadeSlopeVariance(modes, read = false) {
  const { size: N, cascades: C, kx, kz, h0 } = modes, cw = Math.cos(modes.heading), sw = Math.sin(modes.heading);
  const out = [];
  for (let c = 0; c < C; c++) {
    let up = 0, cross = 0;
    const b = read ? modes.bands[c] : null, cr = b && Math.cos(b.turn), sr = b && Math.sin(b.turn), a = b && b.patch / N;
    for (let e = c * N * N; e < (c + 1) * N * N; e++) {
      const P = 2 * (h0[e * 4] ** 2 + h0[e * 4 + 1] ** 2) * (b ? (2 + Math.cos((kx[e] * cr + kz[e] * sr) * a)) * (2 + Math.cos((kz[e] * cr - kx[e] * sr) * a)) / 9 : 1);
      if (!P) continue;
      const ku = kx[e] * cw + kz[e] * sw, kc = -kx[e] * sw + kz[e] * cw;
      up += P * ku * ku; cross += P * kc * kc;
    }
    out.push({ up, cross });
  }
  return out;
}
/** cascadeSlopeVariance of a chop, kept on it with the modes it is of (a new wind makes new ones); with slopes: 'measured-tail' as its textures' reads show it. */
const drawnVariance = chop => {
  if (!chop.__slopeVariance || (chop.__slopeModes && chop.__slopeModes !== chop.modes)) { chop.__slopeVariance = cascadeSlopeVariance(chop.modes, !!chop.modes.slopes); chop.__slopeModes = chop.modes; }
  return chop.__slopeVariance;
};
/** The wind (m/s) a sea is shaded for, one for the drawn waves and the slopes too small to draw: the drawn waves' own where there are
 *  any, else the environment's (env.wind.speed: a uniform or a number), else 7. */
export const seaWind = (env, chop = null) => chop?.modes?.wind ?? env?.wind?.speed?.value ?? (typeof env?.wind?.speed === 'number' ? env.wind.speed : 7);
/** The slopes of a windy sea in one account: { wind, measured, drawn, rest, exact }, each { up, cross } mean squares: Cox and Munk's, what
 *  the chop's cascades (daedala/solvers/windwaves) carry, and what is left to slopes too small to draw. With a chop made with
 *  slopes: 'measured-tail' (exact) the rest is just the difference, and one that comes out below nothing is an error. Without it a chop's own
 *  law may carry more than was measured, and the rest is kept at a fifth of the measured at least (chosen): the two together are then too steep. */
export function slopeAccount(env, chop = null) {
  const wind = seaWind(env, chop), { up, cross } = coxMunk(wind), exact = !!chop?.modes?.slopes, measured = { up, cross };
  const drawn = chop ? drawnVariance(chop).reduce((a, b) => ({ up: a.up + b.up, cross: a.cross + b.cross }), { up: 0, cross: 0 }) : { up: 0, cross: 0 };
  const left = { up: up - drawn.up, cross: cross - drawn.cross };
  if (exact && Math.min(left.up, left.cross) < 0) throw new Error(`sea: the drawn waves carry more slope than was measured at ${wind} m/s (${drawn.up}, ${drawn.cross} of ${up}, ${cross})`);
  return { wind, measured, drawn, rest: exact || !chop ? left : { up: Math.max(left.up, up * 0.2), cross: Math.max(left.cross, cross * 0.2) }, exact };
}

// ---- TSL
/** The slope variance left to the slopes not drawn, where the chop is drawn at `weight` of its slope and `faded` is what the footprint has
 *  taken of its cascades (chopSlope's or chopOnFace's variance): measured less drawn, weight^2 (all - faded). For an exact account. */
export const undrawnSlopes = (acc, faded, weight = 1) => {
  const w2 = node(weight).mul(node(weight)), all = vec2(acc.drawn.up, acc.drawn.cross);
  return max(vec2(acc.measured.up, acc.measured.cross).sub(all.sub(faded).mul(w2)), vec2(0));
};
export const fresnel = (cosI, ior = SEA_IOR) => {
  const c = clamp(node(cosI), 0, 1), s2 = float(1).sub(c.mul(c)).div(ior * ior), ct = sqrt(max(float(1).sub(s2), 0));
  const rs = c.sub(ct.mul(ior)).div(max(c.add(ct.mul(ior)), 1e-6)), rp = c.mul(ior).sub(ct).div(max(c.mul(ior).add(ct), 1e-6));
  return select(s2.greaterThanEqual(1), float(1), rs.mul(rs).add(rp.mul(rp)).mul(0.5));
};
// Natural water's phase function: a sharp forward lobe from particles (most light scattered within a few degrees) and a
// broader part: two Henyey-Greenstein terms, 0.9752 at g 0.9348 and 0.0248 at g 0.5, fitted to the two numbers that sum up
// Petzold's measured "average particle" function (Mobley 1994, Light and Water, table 3.10): its mean cosine, 0.924, and
// its backscattered share, 0.0183. (A single term at g 0.88 has half again that share and about twice the light at 30
// degrees: it lit a whole wave face looked at toward the sun.)
export const PHASE = { a: 0.9752, g1: 0.9348, g2: 0.5 };
export const waterPhaseJS = c => PHASE.a * hgPhaseJS(c, PHASE.g1) + (1 - PHASE.a) * hgPhaseJS(c, PHASE.g2);
// the phase function's mean cosine (0.924, Petzold's), and the transport extinction of the similarity relation: light on
// its way through water, scattered forward on the way, mostly goes on toward where it was going, so over metres the share
// that arrives is e^(-c' L) with c' = a + b (1 - g), not the beam's a + b (plain JS: a, b in 1/m; daedala/nodes/sdfwater
// dims the sun's light into a wave by it)
export const PHASE_G = PHASE.a * PHASE.g1 + (1 - PHASE.a) * PHASE.g2;
export const transportExtinctionJS = (a, b, g = PHASE_G) => a + b * (1 - g);
// Light through water by successive orders of scattering: a collimated beam (the sun's) crossing `path` metres, seen at an
// angle whose cosine is `cos` from its direction: the radiance per unit of its irradiance, summed over the photons
// scattered n = 1..6 times (Poisson's share for b L), each order spread by the phase function convolved n times (for a
// Henyey-Greenstein lobe, about the lobe with g^n: the mean cosine of n scatterings is exactly g^n), absorbed along the
// path. Checked against a photon-by-photon count through slabs of 0.5 to 4 m (test/unit/sea.test.js): within 15 % from 5 to
// 60 degrees off the beam. The broad lobe's g after n: 0.5 times the mean cosine to the n-1. Bubbles (1/m, g 0.85) by their
// own lobe. Past six orders (a long path: b L of 3 and more) the rest of the light that still goes forward (the transport
// extinction's share, e^(-b (1 - g) L), less what the six orders carry) is spread by the lobe of max(7, b L) orders.
// Plain JS: forwardOrdersJS(cos, path, a, b, bub) (one wavelength).
const pois = (n, m) => { let p = Math.exp(-m); for (let i = 1; i <= n; i++) p *= m / i; return p; };
export function forwardOrdersJS(c, L, a, b, bub = 0) {
  const mw = b * L, mb = bub * L, m = mw + mb; let sum = 0;
  let carried = pois(0, m);
  for (let n = 1; n <= 6; n++) {
    const w = PHASE.a * hgPhaseJS(c, Math.pow(PHASE.g1, n)) + (1 - PHASE.a) * hgPhaseJS(c, PHASE.g2 * Math.pow(PHASE_G, n - 1));
    sum += pois(n, m) * (m > 0 ? (mw * w + mb * hgPhaseJS(c, Math.pow(0.85, n))) / m : 0); carried += pois(n, m);
  }
  const rest = Math.max(0, Math.exp(-(mw * (1 - PHASE_G) + mb * 0.15)) - carried);
  sum += rest * hgPhaseJS(c, Math.pow(PHASE_G, Math.max(7, m)));
  return sum * Math.exp(-a * L);
}
export function forwardOrders({ cos, path, absorption, scatter, bubbles = float(0) }) {
  const L = node(path), mw = scatter.mul(L), mb = node(bubbles).mul(L), m = mw.add(vec3(mb)), em = exp(m.negate());
  let sum = vec3(0), pw = vec3(1), fact = 1, carried = em;
  for (let n = 1; n <= 6; n++) {
    pw = pw.mul(m); fact *= n;
    const w = hgPhase(cos, Math.pow(PHASE.g1, n)).mul(PHASE.a).add(hgPhase(cos, PHASE.g2 * Math.pow(PHASE_G, n - 1)).mul(1 - PHASE.a));
    const lobe = mw.mul(w).add(vec3(mb.mul(hgPhase(cos, Math.pow(0.85, n))))).div(max(m, vec3(1e-6)));
    const pn = em.mul(pw).div(fact);
    sum = sum.add(pn.mul(lobe)); carried = carried.add(pn);
  }
  // (past six orders: what still goes forward by the transport extinction, less what the six carry, by a broad lobe)
  const rest = max(exp(mw.mul(1 - PHASE_G).add(vec3(mb.mul(0.15))).negate()).sub(carried), vec3(0));
  const gR = pow(float(PHASE_G), max(m.y, float(7)));
  sum = sum.add(rest.mul(hgPhase(cos, gR)));
  return sum.mul(exp(absorption.mul(L).negate()));
}
// (visibleWeight's plain twin, over a level surface (geometric normal straight up))
export function visibleWeightJS({ normal, view, variance, wind = [1, 0] }) {
  const nl = Math.hypot(...normal), m = normal.map(x => x / nl), vl = Math.hypot(...view), v = view.map(x => x / vl), cv = v[1];
  if (cv <= 1e-3) return 1;
  const wl = Math.hypot(wind[0], wind[1]), tl = Math.hypot(v[0], v[2]) || 1e-6, cu = (v[0] * wind[0] + v[2] * wind[1]) / (wl * tl), cc2 = Math.max(0, 1 - cu * cu);
  const vo = Math.max(variance[0] * cu * cu + variance[1] * cc2, 1e-8), vm = v[0] * m[0] + v[1] * m[1] + v[2] * m[2];
  return Math.max(vm, 0) / ((1 + maskingJS(cv, vo)) * cv * Math.max(m[1], 1e-3));
}
export const waterPhase = c => hgPhase(c, PHASE.g1).mul(PHASE.a).add(hgPhase(c, PHASE.g2).mul(1 - PHASE.a));
export const hgPhase = (c, g) => { const gg = node(g); return float(1).sub(gg.mul(gg)).div(pow(max(float(1).add(gg.mul(gg)).sub(gg.mul(c).mul(2)), 1e-5), 1.5).mul(4 * Math.PI)); };
// Smith's Lambda (TSL): erfc by Abramowitz and Stegun 7.1.26 (|error| < 1.5e-7)
const erfc = x => { const t = float(1).div(float(1).add(x.abs().mul(0.3275911))); const y = t.mul(float(0.254829592).add(t.mul(float(-0.284496736).add(t.mul(float(1.421413741).add(t.mul(float(-1.453152027).add(t.mul(1.061405429))))))))).mul(exp(x.mul(x).negate())); return select(x.greaterThanEqual(0), y, float(2).sub(y)); };
const masking = (cosV, v) => {
  const c = clamp(cosV, 1e-4, 1), nu = c.div(sqrt(max(float(1).sub(c.mul(c)), 1e-8))).div(sqrt(v.mul(2)));
  return select(nu.greaterThan(8), float(0), max(exp(nu.mul(nu).negate()).div(nu.mul(Math.sqrt(Math.PI))).sub(erfc(nu)), 0).mul(0.5));
};
// the frame of a normal: the wind's direction laid in its plane, and the one across
export const windFrame = (n, wind) => { const w = vec3(wind.x, 0, wind.y), tu = normalize(w.sub(n.mul(dot(w, n))).add(vec3(1e-6, 0, 0))); return { tu, tc: normalize(n.cross(tu)) }; };
export const smithLambda = (cosV, variance) => masking(cosV, variance);
// the weight a pixel gives the facet it draws (normal) where that facet's slope is finer than the drawn surface's shape
// (geometric: the shape's own normal), so not hidden by it: the distribution of visible normals over the distribution of
// the normals on the surface, G1(v, m) <v, m> / (cos theta_v <m, n>) (Heitz 2014, "Understanding the Masking-Shadowing
// Function in Microfacet-Based BRDFs", JCGT 3(2), eqs. 16 and 43: Smith's masking, chi+(v.m) / (1 + Lambda(v)), Lambda for
// Gaussian slopes of variance (along, across the wind) projected on the view's azimuth, eq. 80). 0 for a facet turned from
// the eye, over 1 for one facing it at a grazing look, 1 on average over the slopes; 1 seen from overhead
export function visibleWeight({ normal, geometric, view, variance, wind = vec2(1, 0) }) {
  const m = normalize(normal), n = normalize(geometric), v = normalize(view), cv = dot(v, n);
  const { tu, tc } = windFrame(n, wind), vt = v.sub(n.mul(cv)), lt = max(length(vt), 1e-6), cu = dot(vt, tu).div(lt), cc = dot(vt, tc).div(lt);
  const vo = max(variance.x.mul(cu.mul(cu)).add(variance.y.mul(cc.mul(cc))), 1e-8);
  return select(cv.greaterThan(1e-3), max(dot(v, m), 0).div(float(1).add(masking(cv, vo)).mul(cv).mul(max(dot(m, n), 1e-3))), float(1));
}

export function sunGlitter({ normal, view, sunDir, wind = vec2(1, 0), variance, ior = SEA_IOR }) {
  const n = normalize(normal), v = normalize(view), l = normalize(sunDir), h = normalize(v.add(l));
  const nv = dot(n, v), nl = dot(n, l), nh = dot(n, h), { tu, tc } = windFrame(n, wind);
  const va = max(variance, vec2(MIN_VARIANCE)), nhs = max(nh, 1e-3);
  const zu = dot(h, tu).negate().div(nhs), zc = dot(h, tc).negate().div(nhs);
  const p = exp(zu.mul(zu).div(va.x).add(zc.mul(zc).div(va.y)).mul(-0.5)).div(sqrt(va.x.mul(va.y)).mul(2 * Math.PI));
  const vt = va.x.add(va.y).mul(0.5), G = float(1).div(float(1).add(masking(nv, vt)).add(masking(nl, vt)));
  const r = fresnel(dot(v, h), ior).mul(p).mul(G).div(max(nv, 1e-3).mul(4).mul(pow(nhs, 4)));
  const ok = nv.greaterThan(0).and(nl.greaterThan(0)).and(nh.greaterThan(0));
  const out = select(ok, r, float(0));
  // (the slopes' density at the slope that mirrors the sun, for glitterSparkle)
  out.slopeDensity = select(ok, p, float(0));
  return out;
}

/** The brightest a glint can be: the sun's own image mirrored by Fresnel's share, E_sun F / (the sun's solid angle, 6.8e-5 sr). */
export const sunImage = (sunColor, cosV, ior = SEA_IOR) => sunColor.mul(fresnel(cosV, ior).max(0.02)).mul(1 / 6.8e-5);

// Glitter as sparkles. The averaged law above draws the glitter path's mean; a photograph shows it as separate glints,
// each a small facet of the surface turned to mirror the sun, far more of them toward the sun's image and fewer away.
// Each pixel covers a footprint of the surface holding a number of facets that mirror the sun: on average
// lambda = density x area x p(slope) x the sun's solid angle in slope space (its disc, 0.0047 rad across: pi (0.0047/2)^2
// x 4, chosen to the order of the slopes' spread over a disc), and in a given pixel and moment a Poisson-distributed count
// of them (Deliot and Belcour 2023, "Real-time Rendering of Glinty Appearances using Distributed Binomial Laws on
// Anisotropic Grids", simplified: a world-space grid matched to the pixel's footprint, two grid sizes blended so nothing
// pops, the count drawn again `rate` times a second as the capillary waves move). The glitter is multiplied by
// count / lambda: the mean is unchanged, where lambda is large (far off, broad footprints) it is smooth, where small it is
// sparse bright points, the mean kept down to an expected count of 1 in 100,000 pixels. density: facets a square metre (capillary wavelets about 2 cm apart: 2500, chosen).
// glitterSparkle({ glitter (sunGlitter's result), position (world xz), footprint (m: a pixel's length on the surface along the look, its
// width across the look over the cosine there, as the sea's own footprint), view, normal, time, density, rate, rare })
//   -> float multiplier (mean 1)
// rare (opt-in, 0..1; 1 by default): the share of the mean drawn where fewer than one pixel in 100,000 would hold a glint. Beside
// pixels that count theirs, nearly all none, the whole mean ends in an edge: near the eye, over still water under a low sun.
const SUN_SLOPE_AREA = Math.PI * 0.0047 * 0.0047;
// (a cell's draw, 0 up to 1 by steps of 2^-24: Jarzynski and Olano 2020, "Hash Functions for GPU Rendering", pcg3d. The usual fract(sin(x) 43758) is a multiple of
// 1/256 nearly everywhere in 32-bit floats, and where far fewer than one cell in 256 holds a glint it hardly ever drew one)
const cellDraw = (cell, k) => {
  const a = uvec3(ivec3(ivec2(cell), int(k))).mul(uint(1664525)).add(uint(1013904223));
  const stir = v => { const x = v.x.add(v.y.mul(v.z)), y = v.y.add(v.z.mul(x)); return uvec3(x, y, v.z.add(x.mul(y))); }, b = stir(a);
  return float(stir(b.bitXor(b.shiftRight(uvec3(16)))).x.shiftRight(uint(8))).mul(2 ** -24);
};
export function glitterSparkle({ glitter, position, footprint, view, normal, time, density = 2500, rate = 25, rare = null }) {
  const cosV = max(abs(dot(normalize(view), normalize(normal))), 0.02);
  // (the pixel lies footprint long on the surface and footprint cosV across)
  const A = node(footprint).mul(node(footprint)).mul(cosV);
  const lam = float(density).mul(A).mul(glitter.slopeDensity ?? float(1)).mul(SUN_SLOPE_AREA);
  // the count, by its cumulative distribution (exact to four; past lambda 6 a normal approximation, clamped)
  const poisson = u => {
    const e = exp(lam.negate()), p0 = e, p1 = e.mul(lam), p2 = p1.mul(lam).div(2), p3 = p2.mul(lam).div(3);
    const small = select(u.lessThan(p0), float(0), select(u.lessThan(p0.add(p1)), float(1), select(u.lessThan(p0.add(p1).add(p2)), float(2), select(u.lessThan(p0.add(p1).add(p2).add(p3)), float(3), float(4)))));
    // (the normal approximation by a Box-Muller-free inverse: the logit's spread matched, chosen)
    const z = log(u.div(float(1).sub(u).max(1e-6)).max(1e-6)).mul(0.551);
    return select(lam.lessThan(6), small, max(lam.add(z.mul(sqrt(lam))), 0));
  };
  const L = log(max(A, 1e-8)).div(2 * Math.LN2), l0 = floor(L), f = L.sub(l0);
  const slot = floor(node(time).mul(rate));
  const at = lvl => { const cell = floor(position.div(pow(float(2), lvl))); return poisson(cellDraw(cell, slot.mul(64).add(lvl))); };
  const n = mix(at(l0), at(l0.add(1)), f);
  return select(lam.greaterThan(1e-5), n.div(max(lam, 1e-5)), rare == null ? float(1) : node(rare));
}

// (skyShareJS, which says why)
const belowAt = x => erfc(x.mul(-Math.SQRT1_2)).mul(0.5), densityAt = x => exp(x.mul(x).mul(-0.5)).mul(1 / Math.sqrt(2 * Math.PI));
export function skyShare({ normal, view, variance, skyline, ior = SEA_IOR }) {
  const n = normalize(normal), v = normalize(view), c = clamp(dot(n, v), 1e-3, 0.9999), t = c.div(sqrt(float(1).sub(c.mul(c)))), s2 = max(variance.x.add(variance.y).mul(0.5), MIN_VARIANCE), s = sqrt(s2), P = belowAt(t.div(s)), p = densityAt(t.div(s));
  const D = t.mul(P).add(s.mul(p)), m = s2.mul(P).div(D), w = sqrt(max(s2.mul(t.mul(P).add(s.mul(p).mul(2))).div(D).sub(m.mul(m)), 1e-8));
  const F = x => fresnel(t.add(x).div(sqrt(t.mul(t).add(1).mul(x.mul(x).add(1)))), ior), f0 = F(max(m.sub(w.mul(0.5)), float(1e-3).sub(t))).toVar(), f1 = F(m.add(w.mul(0.5))).toVar(), u = log(f0.div(f1)).div(w).mul(s2).negate().toVar();
  const past = from => { const x = max(from, t.negate()), z = u.sub(x).div(s), b = belowAt(z).toVar(), q = s.mul(densityAt(z)).toVar(), e = u.mul(b).add(q); return vec2(t.mul(b).add(e), t.mul(e).add(u.mul(u).add(s2).mul(b)).add(q.mul(x.add(u)))).toVar(); };
  const up = asin(clamp(reflect(v.negate(), n).y, -1, 1)), r = up.sub(c.mul(s2).mul(2).div(max(cos(up), 0.3))).toVar(), line = max(skyline, 0), all = past(t.negate()), a = past(line.sub(r).mul(0.5)), g = past(line.add(r).mul(-0.5)), o = past(r.mul(-0.5));
  const over = a.x.add(all.x).sub(g.x), high = r.mul(a.x.add(g.x).sub(all.x)).add(a.y.add(g.y).sub(all.y).mul(2)), bare = r.mul(o.x.mul(2).sub(all.x)).add(o.y.mul(2).sub(all.y).mul(2)).div(all.x);
  return { share: over.div(all.x), raise: clamp(high.div(max(over, 1e-7)).sub(bare), 0, 1.2), mirrored: sqrt(f0.mul(f1)).mul(exp(u.mul(u.mul(0.5).sub(m)).div(s2))).mul(all.x).div(D) };
}
// seenReads({ normal, view, wind, variance: vec2 (along, across the wind), ior }) -> two { F, ray (the look mirrored there), rough }: seenFacetsJS and seenReadsJS, which say why; one: a single read in their stead, in the light's middle, blurred by the lobe's spread too
export function seenReads({ normal, view, wind = vec2(1, 0), variance, ior = SEA_IOR, one = false }) {
  const n = normalize(normal), v = normalize(view), { tu } = windFrame(n, wind), nv = dot(n, v), c = clamp(nv, 1e-3, 0.9999), flat = v.sub(n.mul(nv)), e = flat.div(max(length(flat), 1e-4)).toVar(), q = dot(e, tu), q2 = q.mul(q).toVar();
  const along = max(mix(variance.y, variance.x, q2), MIN_VARIANCE).toVar(), across = max(mix(variance.x, variance.y, q2), MIN_VARIANCE).toVar(), t = c.div(sqrt(float(1).sub(c.mul(c)))).toVar(), s = sqrt(along).toVar(), a = t.div(s).toVar();
  const P = belowAt(a).toVar(), p = densityAt(a).mul(s).toVar(), D = t.mul(P).add(p).toVar(), m = along.mul(P).div(D).toVar(), w2 = max(along.mul(t.mul(P).add(p.mul(2))).div(D).sub(m.mul(m)), 1e-8).toVar();
  const k = NODES.k.map(r => vec3(...r)), z = vec3(...NODES.end).add(k[0].mul(k[1].mul(a).add(1)).div(k[5].mul(a).add(k[4]).mul(a).add(k[3]).mul(a).add(k[2]).mul(a).add(1))).toVar(), share = z.yxx.mul(z.zzy).add(1).div(z.sub(z.yxx).mul(z.sub(z.zzy)));
  const x = z.mul(sqrt(w2)).add(m).toVar(), ck = max(x.add(t).div(sqrt(x.mul(x).add(1).mul(t.mul(t).add(1)))), 1e-3).toVar(), blur = ck.mul(ck).mul(across).toVar(), at = z.mul(sqrt(max(blur.negate().add(w2), 0))).add(m).toVar();
  const w = share.mul(vec3(fresnel(ck.x, ior), fresnel(ck.y, ior), fresnel(ck.z, ior))).toVar(), W = w.x.add(w.y).add(w.z).toVar(), mean = y => dot(w, y).div(W), mid = mean(at).toVar(), off = at.sub(mid).toVar(), off2 = off.mul(off).toVar(), wide = max(mean(off2), 1e-8).toVar();
  const rayOf = y => reflect(v.negate(), normalize(n.add(e.mul(y)))).toVar(), rough = y => sqrt(sqrt(y.mul(2 * Math.LN2))).clamp(0, 1).toVar();
  if (one) return [{ F: W, ray: rayOf(mid), rough: rough(mean(blur).add(wide.mul(0.5))) }];
  const b = mean(off2.mul(off)).div(wide).mul(0.5).toVar(), r = sqrt(b.mul(b).add(wide)).toVar(), g = b.div(r).mul(0.5).toVar(), R = rough(mean(blur)), node = b.add(mid).toVar();
  return [{ F: W.mul(g.add(0.5)).toVar(), ray: rayOf(node.sub(r)), rough: R }, { F: W.mul(float(0.5).sub(g)).toVar(), ray: rayOf(node.add(r)), rough: R }];
}
// (partsJS, overLineJS)
const partsOf = (rises, F) => {
  const g = F[0].div(F[0].add(F[1])).toVar(), mid = mix(rises[1], rises[0], g).toVar();
  return { rise: rises.map(r => mix(mid, r, Math.SQRT1_2).toVar()), spread: max(abs(rises[1].sub(rises[0])).mul(sqrt(g.mul(float(1).sub(g)))).mul(Math.SQRT1_2), 0.01).toVar() };
};
const overLine = (rise, spread, ray, line, weight, turned, ior) => {
  const at = l => { const a = rise.sub(l).div(spread).toVar(), b = rise.add(l).div(spread).negate().toVar(), A = belowAt(a).toVar(), B = belowAt(b).toVar(); return vec3(A.add(B), rise.mul(A.sub(B)).add(spread.mul(densityAt(a).add(densityAt(b)))), A); }, o = at(max(line, 0)).toVar(), some = step(1e-5, o.x).toVar();
  const raise = max(o.y.div(max(o.x, 1e-5)).sub(at(float(0)).y), 0).mul(some).mul(weight).toVar(), up = abs(ray).add(raise).toVar(), again = fresnel(max(sin(min(up, 1.5)), 0.02), ior).toVar(), both = mix(float(1), o.z.add(o.x.sub(o.z).mul(again)).div(max(o.x, 1e-5)), some), down = ray.lessThan(0);
  // (turned: a ray that goes down is read turned up, and its second mirror is not in the read)
  return { share: min(o.x, 1), read: turned ? select(down.and(turned.not()), up.negate(), up) : select(down, up.negate(), up), gain: mix(float(1), both.div(turned ? select(down.and(turned.not()), again, float(1)) : select(down, again, float(1))), turned ? select(turned, float(1), min(raise.div(spread.mul(0.5)), 1)) : min(raise.div(spread.mul(0.5)), 1)) };
};
// (the water's own light out of a deep body of it, in the sky's light and half the sun's: a face the sun stands behind, as drawn from in front, was within a tenth of it in the red and the green and a third darker in the blue)
export const waveFace = ({ optics, turbid = float(0), ambient, sunColor }) => rrsWith(optics, node(turbid)).mul(ambient.add(sunColor.mul(0.5)));

// the sky reflected, over the unresolved slopes: the mean normal and four normals tilted a standard deviation along and
// across the wind (weights of a 5-point rule for a Gaussian: 1/3 at the centre, 1/6 each side, which keeps its variance)
// (raise (opt-in, rad): the sky read that much higher, for a sea with its low sky hidden: skyShare)
// (lobe (opt-in): by the slopes one sees in place of the drawn facet's own, seenReads: the one rule for all water, near, far and in a wave. fresnel is then their mean share, and 1 - fresnel what they let through. A ray that goes down meets the water before it:
// envMap's own low half says what it sees there (let it be the sea from just over it, the sky mirrored in it by Fresnel's share over its own dark), without a map it is turned up and mirrored once more. turned (bool node): such a ray is turned up whole, the caller
// has followed it to that water himself. past: { line (rad over the level), weight (0..1), light (vec3) }: something stands behind the water, as high as the line: each read's part under it shows `light`, the part over it the sky there; returned as `before` beside
// `color`, which is the sky's light with nothing there)
// (lobe a node, 0..1: that share of it by the slopes one sees, the rest by the drawn facet's own, with nothing standing behind; asked anew at every pixel, and at 0 and 1 only the one is worked out: for a sea that meets water which mirrors by its drawn facets
// alone (sdfwater's facetMirror), while that is drawn. In one picture the two are an edge: at a low look the lobe is a third darker)
export function skyReflection({ normal, view, sky, wind = vec2(1, 0), variance = vec2(0), ior = SEA_IOR, taps = 5, envMap = null, raise = null, lobe = false, turned = null, past = null }) {
  if (lobe?.isNode) {
    // (what both ask for is worked out before either: a node first met inside a branch is known nowhere else)
    const w = float(lobe).toVar(), of = { normal: vec3(normal).toVar(), view: vec3(view).toVar(), variance: vec2(variance).toVar(), sky, wind, ior, taps, envMap }, behind = past ? { line: float(past.line).toVar(), weight: node(past.weight).toVar(), light: vec3(past.light).toVar() } : null;
    const color = vec3(0).toVar(), F = float(0).toVar(), before = past ? vec3(0).toVar() : null, add = (q, k) => { color.addAssign(q.color.mul(k)); F.addAssign(q.fresnel.mul(k)); if (past) before.addAssign((q.before ?? q.color).mul(k)); };
    If(w.greaterThan(0), () => { add(skyReflection({ ...of, lobe: true, turned, past: behind }), w); }); If(w.lessThan(1), () => { add(skyReflection(of), float(1).sub(w)); });
    return { color, fresnel: F, before };
  }
  if (lobe) {
    // (taps 1: one read, for water that is only seen through other water)
    const list = seenReads({ normal, view, wind, variance, ior, one: taps <= 1 && !past }), reads = list.map(({ ray }) => vec3(ray.x, turned ? select(turned, abs(ray.y), ray.y) : ray.y, ray.z)), stands = past ? node(past.weight).greaterThan(1e-3).toVar() : null;
    // (what stands behind is worked out only where it does: elsewhere a read goes the way its slopes mirror the look, and `before` is `color`)
    const over = past ? reads.map(r => ({ read: r.toVar(), share: float(1).toVar(), gain: float(1).toVar() })) : null;
    if (past) If(stands, () => {
      const rises = list.map(f => asin(clamp(f.ray.y, -1, 1)).toVar()), parts = partsOf(rises, list.map(f => f.F));
      list.forEach(({ ray }, i) => { const o = over[i], q = overLine(parts.rise[i], parts.spread, rises[i], past.line, past.weight, turned, ior), up = q.read.toVar(), c = cos(up).div(max(length(ray.xz), 1e-4)); o.read.assign(vec3(ray.x.mul(c), sin(up), ray.z.mul(c))); o.share.assign(q.share); o.gain.assign(q.gain); });
    });
    const got = list.map(({ F: w, rough }, i) => { const r = past ? over[i].read : reads[i]; return (envMap ? pmremTexture(envMap, normalize(r), rough) : sky(normalize(vec3(r.x, max(abs(r.y), 0.002), r.z))).mul(select(r.y.lessThan(0), fresnel(max(r.y.negate(), 0.02), ior), float(1)))).mul(w).toVar(); });
    const color = got.reduce((s, g) => s.add(g)), F = list.map(f => f.F).reduce((s, w) => s.add(w)); if (!past) return { color, fresnel: F.toVar(), before: null };
    const before = color.toVar(); If(stands, () => { before.assign(got.map((g, i) => mix(past.light.mul(list[i].F), g.mul(over[i].gain), over[i].share)).reduce((s, b) => s.add(b))); });
    return { color, fresnel: F.toVar(), before };
  }
  const n = normalize(normal), v = normalize(view), { tu, tc } = windFrame(n, wind), sd = sqrt(max(variance, vec2(0))).mul(Math.sqrt(1.5));
  const higher = r => { if (!raise) return r; const c = cos(raise), s = sin(raise), l = max(length(r.xz), 1e-4), k = l.mul(c).sub(r.y.mul(s)).div(l); return vec3(r.x.mul(k), l.mul(s).add(r.y.mul(c)), r.z.mul(k)); };
  if (envMap) {
    // (from a prefiltered environment map (three's PMREM of the same sky): one read, blurred as the slopes spread the
    // reflection: a Gaussian of slope variance s^2 an axis is about a GGX lobe of alpha sqrt(2 s^2), roughness sqrt(alpha))
    const r0 = reflect(v.negate(), n), r = normalize(vec3(r0.x, max(r0.y, 0.002), r0.z));
    const rough = pow(max(variance.x.add(variance.y), 1e-6), 0.25).clamp(0, 1);
    const F = fresnel(dot(n, v), ior).mul(select(dot(n, v).greaterThan(0), float(1), float(0)));
    return { color: pmremTexture(envMap, higher(r), rough).mul(F), fresnel: F };
  }
  const one = m => {
    const nn = normalize(m), r0 = reflect(v.negate(), nn), r = normalize(vec3(r0.x, max(r0.y, 0.002), r0.z));
    const F = fresnel(dot(nn, v), ior).mul(select(dot(nn, v).greaterThan(0), float(1), float(0)));
    return { c: sky(higher(r)).mul(F), F };
  };
  if (taps <= 1) { const a = one(n); return { color: a.c, fresnel: a.F }; }
  const list = [[n, 1 / 3], [n.add(tu.mul(sd.x)), 1 / 6], [n.sub(tu.mul(sd.x)), 1 / 6], [n.add(tc.mul(sd.y)), 1 / 6], [n.sub(tc.mul(sd.y)), 1 / 6]];
  let color = vec3(0), F = float(0);
  for (const [m, w] of list) { const a = one(m); color = color.add(a.c.mul(w)); F = F.add(a.F.mul(w)); }
  return { color, fresnel: F };
}

// a windwaves sea's slope where a pixel covers `footprint` metres: each cascade's slope faded out between the footprints
// where its middle wave and its shortest wave fall under two pixels (chosen: the Nyquist limit, each end), its slope
// variance moved into the unresolved slopes as it fades (the variance it carries, times 1 - w^2)
// (spacing (opt-in, m): the vertex spacing of the mesh the chop is drawn on; also returns slopeBelow and varianceBelow, the
// drawn slope and its variance of the cascades that mesh does not carry as shape: carried where a cascade's middle wave
// spans four vertex spacings, none where it spans two (Nyquist), between them in part: chosen; for seaSurface's below)
export function chopSlope(chop, xz, footprint, spacing = null) {
  const sv = drawnVariance(chop);
  let slope = vec2(0), variance = vec2(0), slopeBelow = vec2(0), varianceBelow = vec2(0);
  chop.bands.forEach((b, c) => {
    if (!(b.to > b.from)) return;
    const shortest = 2 * Math.PI / b.to, middle = 2 * Math.PI / Math.sqrt(b.from * b.to);
    const w = smoothstep(middle * 0.5, shortest * 0.5, footprint);
    const s = texture(chop.textures[c].slope, chop.tsl.uvOf(xz, b)).level(0).xy;
    slope = slope.add(s.mul(w));
    variance = variance.add(vec2(sv[c].up, sv[c].cross).mul(float(1).sub(w.mul(w))));
    if (spacing != null) {
      const h = node(spacing), wb = w.mul(float(1).sub(smoothstep(h.mul(2), h.mul(4), float(middle))));
      slopeBelow = slopeBelow.add(s.mul(wb));
      varianceBelow = varianceBelow.add(vec2(sv[c].up, sv[c].cross).mul(wb.mul(wb)));
    }
  });
  return spacing != null ? { slope, variance, slopeBelow, varianceBelow } : { slope, variance };
}

// The wind sea's slopes on a surface that may be steep: on the flat the sea's own pattern over the level plane; on a steep face
// the same pattern over the frame's length and height or its width and height, whichever the face looks across, so the ripples
// keep their shape on the face instead of running down it as the flat's contours would; the flat and the steep blended over
// normals 35 to 65 degrees from level, the two steep ones where the face looks between them. The frames are fixed, never turned
// with the normal: a pattern read at the place's distance along a direction turned with the normal slides by that distance (metres,
// a hundred metres off) for every degree the normal wavers, and draws each small dip in the surface as a nest of rings. The
// patterns are nowhere alike, so a blend by weights w alone would flatten the ripples (to 1 / sqrt 2 halfway); divided by the root
// of the sum of w^2 it keeps their slopes' variance. (Inside a TSL function: it branches.)
//   chopOnFace(chop, { normal (the frame's), place (m, the frame's; y up), level (xz, m, the level pattern's own), turn (the level
//     pattern's directions to the frame's), footprint }) -> { slope (vec3, the frame's: the normal less this, normalised, is the
//     rippled one), variance (what the footprint has faded, as chopSlope's) }
export function chopOnFace(chop, { normal, place, level, turn = v => v, footprint }) {
  const N = vec3(normal).toVar(), P = vec3(place).toVar(), nx2 = N.x.mul(N.x), nz2 = N.z.mul(N.z), flat = smoothstep(0.42, 0.82, N.y.abs()), steep = float(1).sub(flat), across = smoothstep(0.3, 0.7, nz2.div(nx2.add(nz2).max(1e-5)));
  const slope = vec3(0).toVar(), variance = vec2(0).toVar(), W2 = float(0).toVar();
  const lay = (w0, at, a, b) => { const w = w0.toVar(); If(w.greaterThan(0.003), () => {
    // (the pattern's two directions as they fall in the surface's tangent plane)
    const c = chopSlope(chop, at, footprint), on = t => normalize(t.sub(N.mul(dot(N, t))).add(t.mul(1e-4)));
    slope.addAssign(on(a).mul(c.slope.x).add(on(b).mul(c.slope.y)).mul(w)); variance.addAssign(c.variance.mul(w.mul(w))); W2.addAssign(w.mul(w));
  }); };
  const X = vec3(1, 0, 0), Y = vec3(0, 1, 0), Z = vec3(0, 0, 1);
  lay(flat, level, turn(X), turn(Z)); lay(steep.mul(across), P.xy, X, Y); lay(steep.mul(float(1).sub(across)), P.zy.add(vec2(37.3, 18.1)), Z, Y);   // (set off, so the two are never the same waves where x = z)
  return { slope: slope.div(W2.max(1e-6).sqrt()), variance: variance.div(W2.max(1e-6)) };
}

// how far a ray inside the water runs before it leaves through a height field: a march of `steps` steps, each farther
// (geometric from `first` to `length`), then halving at the crossing; DEEP (1e4 m) if it never leaves within `length`
export const DEEP = 1e4;
export function thicknessInHeightfield({ height, origin, dir, steps = 10, length: L = 8, first = 0.03 }) {
  return Fn(() => {
    const t = float(first).toVar(), tPrev = float(0).toVar(), out = float(DEEP).toVar(), done = float(0).toVar();
    const grow = Math.pow(L / first, 1 / Math.max(steps - 1, 1));
    Loop(steps, () => {
      If(done.lessThan(0.5), () => {
        const q = origin.add(dir.mul(t));
        If(q.y.greaterThan(height(q.xz)), () => {
          const lo = tPrev.toVar(), hi = t.toVar();
          Loop(4, () => { const m = lo.add(hi).mul(0.5), qm = origin.add(dir.mul(m)); If(qm.y.greaterThan(height(qm.xz)), () => { hi.assign(m); }).Else(() => { lo.assign(m); }); });
          out.assign(lo.add(hi).mul(0.5)); done.assign(1);
        });
        tPrev.assign(t); t.assign(min(t.mul(grow), L));
      });
    });
    return out;
  })();
}

// the light leaving the water toward the eye, before Fresnel's reflection is added
export function waterLight({ normal, view, sunDir, sunColor, sky, medium, optics = null, thickness = float(1e3), sunPath = null, turbid = float(0), phaseG = null, ambient = vec3(0.5), behind = null, behindIn = null, ior = SEA_IOR, bodyView = false, sunEnters = false, leaves = null }) {
  const n = normalize(normal), v = normalize(view), l = normalize(sunDir), th = node(thickness);
  const opt = optics ?? (medium.__sea ??= seaOptics(medium));
  const cosV = max(dot(n, v), 1e-3), Tv = leaves ?? float(1).sub(fresnel(cosV, ior));
  // the view ray in the water, and the sun's (both refracted at this facet; the sun's at a level surface when it lights
  // the facet's back, as it does through a crest)
  const dv = refract(v.negate(), n, 1 / ior), ds = refract(l.negate(), vec3(0, 1, 0), 1 / ior);
  const Ts = float(1).sub(fresnel(max(l.y, 0), ior));
  const c = opt.extinction.add(vec3(node(turbid))), sig = opt.scatter.add(vec3(node(turbid)));
  // body: deep water's water-leaving radiance, Rrs E_d (E_d: the sky's and the sun's light on a level surface), for the
  // share of the path long enough to make it (the depth it comes from is a few metres: chosen 1 - e^(-t/4))
  const Ed = ambient.add(sunColor.mul(max(l.y, 0)).mul(Ts));
  const deep = float(1).sub(exp(th.div(4).negate()));
  // (bodyView (opt-in): Rrs is the light leaving a level surface seen from above, its way out through the surface counted at
  // near-normal incidence (1 - F(0)); seen at a slant the way out passes 1 - F(theta) of it, so the body is scaled by
  // (1 - F(theta)) / (1 - F(0)): at a low look along the water far less of the water's own light leaves toward the eye)
  const body = rrsWith(opt, turbid).mul(Ed).mul(deep).mul(bodyView ? Tv.div(1 - fresnelJS(1, ior)) : float(1));
  // through: what the ray finds when it comes out of the water's far side, dimmed over the path (out of the back of a thin
  // sheet, nearly parallel to its front: it leaves along the view's own direction)
  const beam = exp(c.mul(th).negate()), back = behind ?? sky(normalize(vec3(v.negate().x, max(v.negate().y, 0.02), v.negate().z)));
  // (behindIn (TSL, 0..1): what is behind stands in the water (the bed): its light passes the surface once, and spreads as it
  // leaves, 1 / n^2 of its radiance)
  const through = back.mul(beam).mul(Tv).mul(behindIn ? mix(Tv, float(1 / (ior * ior)), behindIn) : Tv);
  // scattered sun: single scattering along the view's path in the water, at most the length light survives (a few 1/c), the
  // sun reaching each bit over sunPath (given: a march toward the sun; else a level sea's depth over the refracted sun's
  // cosine), forward-peaked (Henyey-Greenstein about the refracted sun, with a broad part for the bubbles' and the
  // molecules' wider scattering: chosen 0.85 / 0.15)
  const L = min(th, float(40)), mid = L.mul(0.5);
  const sp = sunPath ?? mid.mul(dv.y.abs()).div(max(ds.y.abs(), 0.05));
  const cosS = dot(ds, dv.negate());
  const phase = phaseG == null ? waterPhase(cosS) : hgPhase(cosS, phaseG);
  // (integral over s of sig p e^(-c s) e^(-c sp(s)) ds with the sun's path taken at its middle: sig p (1 - e^(-c L)) / c x e^(-c sp))
  // (sunEnters (opt-in): a sun at a slant is spread over more of the level surface (its cosine in air over that in the water), and what
  // is scattered leaves at 1 / n^2 of its radiance)
  const enters = sunEnters ? max(l.y, 0).div(max(ds.y.abs(), 0.05)).mul(1 / (ior * ior)) : float(1);
  const scattered = sunColor.mul(Ts).mul(enters).mul(Tv).mul(phase).mul(sig).mul(vec3(1).sub(exp(c.mul(L).negate()))).div(c).mul(exp(c.mul(node(sp)).negate()));
  return { color: body.add(through).add(scattered), through, scattered, body };
}

// The water's optical numbers a surface needs, from a daedala/solvers/medium (its spectrum: a, b, bb per wavelength), as
// linear sRGB: extinction along a line of sight (1/m, the medium's own beam over a metre), scattering (1/m), absorption and
// backscattering (1/m, each averaged over the colour's band), and the remote-sensing reflectance Rrs (sr^-1: water-leaving
// radiance per unit of the light on a level surface; Lee, Carder and Arnone 2002: r_rs = (0.089 + 0.125 u) u under the
// surface, u = bb / (a + bb); Rrs = 0.52 r_rs / (1 - 1.7 r_rs)).
export const rrsJS = (a, bb) => { const u = bb / (a + bb), r = (0.089 + 0.125 * u) * u; return 0.52 * r / (1 - 1.7 * r); };
export function seaOpticsJS(medium) {
  const ext = medium.cpu.beam(1).map(t => -Math.log(Math.max(t, 1e-6)));
  const band = f => { const w = rgbOf(() => 1); return rgbOf(i => f(medium.spectrum[i])).map((v, k) => v / w[k]); };
  return { extinction: ext, scatter: medium.cpu.scatter, absorption: band(w => w.a), backscatter: band(w => w.bb), rrs: rgbOfSpectrum(medium.spectrum.map(w => rrsJS(w.a, w.bb))), extraBackscatter: medium.extraBackscatter ?? 0.075 };
}
function seaOptics(medium) {
  const o = seaOpticsJS(medium);
  return { extinction: vec3(...o.extinction), scatter: vec3(...o.scatter), absorption: vec3(...o.absorption), backscatter: vec3(...o.backscatter), rrs: vec3(...o.rrs), extraBackscatter: float(o.extraBackscatter) };
}
// Rrs (TSL) of water that carries more than the medium's own particles: bubbles and stirred sand, scattering `extra` per
// metre, grey, backscattering 7.5 % of it (bubbles a millimetre or so across: g about 0.85, chosen), or the medium's own
// share where it gives one (medium.extraBackscatter, opt-in: carried in seaOptics' extraBackscatter). In the surf zone
// this is what turns a breaking wave's water from the open sea's dark blue to the bright turquoise of a reef break.
export function rrsWith(opt, extra = float(0)) {
  const bb = opt.backscatter.add(vec3(node(extra).mul(opt.extraBackscatter ?? float(0.075)))), u = bb.div(opt.absorption.add(bb)), r = u.mul(0.125).add(0.089).mul(u);
  return r.mul(0.52).div(vec3(1).sub(r.mul(1.7)));
}
export { seaOptics };
/** Two waters' optics blended (TSL, w 0..1 from a to b): where one water gives way to another (a surf zone's to the open sea's). */
export const mixOptics = (a, b, w) => Object.fromEntries(Object.keys(a).map(k => [k, mix(a[k], b[k], w)]));

// (a value per wavelength, 400..700 nm every 10 nm, as linear sRGB under daylight: the medium's own integration)
const rgbOfSpectrum = values => rgbOf((i) => values[i]);

// The surface seen from below (a camera in the water): Snell's window, the sky squeezed into a cone 97 degrees across and
// dimmer toward its rim as Fresnel's reflection grows (from the environment map, blurred by the slopes, or sky(dir)), the
// sun's own image through it where the slopes turn it to the eye; outside the window total internal reflection, the water
// below mirrored (its deep colour, lit by what reaches the camera's depth); foam on the surface seen from below as light
// coming through it (thin foam glows, thick foam is grey: a scattering slab's transmission). The distance's haze is the
// page's post pass (the medium's beam and glow over the path to this surface, by the depth buffer).
// seaFromBelow({ normal (up, toward the air), view (toward the eye, which is below), sunDir, sunColor, ambient, sky,
//   envMap, variance, spread, medium, optics, foam: { cover, thickness } }) -> vec3
// spread (opt-in; inside a TSL function: it branches): the window's and the mirror's shares, and the way the light through the window comes, as means over the slopes too
// small to draw (variance), each facet by the size it is seen at: at one normal alone the window ends in a line as thin as a pixel, which every ripple drawn cuts anew.
// Thirteen places along the plane of the look, a third of a standard deviation apart: a slope across it hardly changes the angle (within 0.04 of the sum over all slopes)
export function seaFromBelow({ normal, view, sunDir, sunColor, ambient = vec3(0.5), sky = null, envMap = null, variance = vec2(0.01), spread = false, medium, optics = null, foam = null, ior = SEA_IOR }) {
  const n = normalize(normal), v = normalize(view), opt = optics ?? (medium.__sea ??= seaOptics(medium));
  const i = v.negate(), cosI = clamp(dot(i, n), 0, 1), out0 = refract(i, n.negate(), ior), tir1 = dot(out0, out0).lessThan(1e-4);
  let tir = tir1, F = select(tir1, float(1), fresnel(cosI, 1 / ior)), out = normalize(select(tir1, vec3(0, 1, 0), out0));
  if (spread) {
    const along = i.sub(n.mul(dot(i, n))), t = along.div(max(length(along), 1e-4)).mul(sqrt(max(variance.x.add(variance.y).mul(0.5), 1e-8))).toVar(), all = float(0).toVar(), through = vec4(0).toVar();
    for (let k = -6; k <= 6; k++) {
      const z = k / 3, m = normalize(n.add(t.mul(z))), c = dot(i, m).toVar(), w = max(c, 0).mul(Math.exp(-z * z / 2)).toVar(), r = refract(i, m.negate(), ior).toVar();
      all.addAssign(w); If(dot(r, r).greaterThan(1e-4), () => { through.addAssign(vec4(r, 1).mul(w.mul(float(1).sub(fresnel(c, 1 / ior))))); });
    }
    F = float(1).sub(through.w.div(max(all, 1e-6))).clamp(0, 1).toVar(); tir = through.w.lessThan(1e-6);
    out = normalize(select(tir, vec3(0, 1, 0), through.xyz.add(vec3(0, 1e-6, 0)))).toVar();
  }
  const rough = pow(max(variance.x.add(variance.y), 1e-6), 0.25).clamp(0, 1);
  const skyC = envMap ? pmremTexture(envMap, out, rough) : sky(normalize(vec3(out.x, max(out.y, 0.01), out.z)));
  // (the sun through the window: its image spread by the slopes as the glitter is from above, the same law)
  const sunImg = sunColor.mul(exp(float(1).sub(dot(out, normalize(sunDir))).div(max(variance.x.add(variance.y), 2e-4)).negate())).div(max(variance.x.add(variance.y), 2e-4).mul(2 * Math.PI));
  const deep = rrsWith(opt, float(0.3)).mul(ambient.add(sunColor.mul(max(sunDir.y, 0)))).mul(Math.PI * 0.5);
  let c = skyC.add(sunImg.mul(select(tir, float(0), float(1)))).mul(float(1).sub(F)).add(deep.mul(F));
  if (foam) {
    const t = node(foam.thickness ?? float(0.3)), T = exp(t.mul(-2.2)).mul(0.85).add(0.05);
    const lit = ambient.mul(1 / Math.PI).add(sunColor.mul(max(sunDir.y, 0)).mul(1 / Math.PI)).mul(T).mul(2.5);
    c = mix(c, lit, clamp(foam.cover, 0, 1));
  }
  return c;
}

// the whole surface: the sky and the sun reflected over the unresolved slopes, the water's own light, foam over both
// (debug (opt-in): one term alone, as sdfwater's debug: 'refl', 'glint', 'through', 'scattered', 'body')
// (below (opt-in): { normal: the drawn surface's own normal, its shape's, variance: vec2 (along, across the wind) of the
// drawn slopes finer than that shape (chopSlope's varianceBelow) }: those slopes are drawn on a surface that does not hide
// any of them, so at a grazing look facets turned from the eye were seen and facets facing it were seen at their own size
// only. The pixel is weighted by visibleWeight, Smith's masking: L = Lmean + W (L(normal) - Lmean), Lmean the same light
// for the shape's normal over those slopes' spread, so what the eye sees on average is the visible normals' mean)
export function seaSurface({ position = positionWorld, normal, view = null, sunDir, sunColor, sky, medium, wind = vec2(1, 0), variance = vec2(0.01), thickness, sunPath, turbid, phaseG, ambient, behind, behindIn = null, foam = null, ior = SEA_IOR, glitterGain = 1, sparkle = null, envMap = null, optics = null, bodyView = false, sunEnters = false, below = null, beyond = null, lobe = false, debug = null }) {
  const v = view ?? normalize(cameraPosition.sub(position));
  const face = beyond ? beyond.light ?? waveFace({ optics: optics ?? (medium.__sea ??= seaOptics(medium)), turbid: turbid ?? float(0), ambient: ambient ?? vec3(0.5), sunColor }) : null;
  const waterOf = (normalIn, varianceIn) => {
    const n0 = normalize(normalIn);
    // (a drawn normal can face away from the eye on the far side of a wave seen at a grazing angle: such a facet is hidden by
    // the one in front of it, so it is tilted back until the eye just sees it)
    const n = normalize(n0.add(v.mul(max(float(0.02).sub(dot(n0, v)), 0))));
    if (lobe) {
      const refl = skyReflection({ normal: n, view: v, sky, wind, variance: varianceIn, ior, envMap, lobe, ...(beyond ? { past: { line: beyond.skyline, weight: node(beyond.weight ?? 1), light: face } } : {}) });
      return lightOf(n, varianceIn, beyond ? mix(refl.color, refl.before, beyond.weight ?? 1) : refl.color, float(1).sub(refl.fresnel));
    }
    const past = beyond ? skyShare({ normal: n, view: v, variance: varianceIn, skyline: beyond.skyline, ior }) : null;
    const refl = skyReflection({ normal: n, view: v, sky, wind, variance: varianceIn, ior, envMap, ...(past ? { raise: past.raise.mul(beyond.weight ?? 1) } : {}) });
    // (before the wave the slopes seen mirror by their mean share, on open water, share 1, by the facet's own as without)
    const near = past ? float(1).sub(past.share).mul(beyond.weight ?? 1) : null, seen = past ? mix(refl.fresnel, past.mirrored, near) : null;
    if (past) refl.color = mix(refl.color, mix(face.mul(seen), refl.color.mul(seen.div(max(refl.fresnel, 1e-4))), past.share), beyond.weight ?? 1);
    return lightOf(n, varianceIn, refl.color, past ? mix(float(1).sub(fresnel(max(dot(n, v), 1e-3), ior)), float(1).sub(past.mirrored), near) : null);
  };
  // (its light: what it mirrors of the sky, the sun's glints, the water's own let through by `leaves`)
  const lightOf = (n, varianceIn, mirrored, leaves) => {
    const g = sunGlitter({ normal: n, view: v, sunDir, wind, variance: varianceIn, ior });
    // (the glints counted only where the glitter is more than a trace: most of the sea has none)
    // (sparkle.from (opt-in): the glitter from which they are counted, 1e-3 by default: under a low sun still, shallow water shows
    // where the count begins as an edge)
    let sp = float(1);
    if (sparkle) { sp = float(1).toVar(); If(g.greaterThan(sparkle.from ?? 1e-3), () => { sp.assign(glitterSparkle({ glitter: g, position: position.xz, footprint: sparkle.footprint, view: v, normal: n, time: sparkle.time, density: sparkle.density, rate: sparkle.rate, rare: sparkle.rare })); }); }
    // (never brighter than the sun's own image mirrored by Fresnel's share: a pixel wholly covered by facets turned to it,
    // E_sun F / (the sun's solid angle, 6.8e-5 sr); a count of glints over a tiny expected number would otherwise pass the
    // half floats a frame is drawn into, and the bloom spreads the infinity)
    const glint = min(sunColor.mul(g).mul(sp).mul(glitterGain), sunImage(sunColor, dot(n, v), ior));
    const own = waterLight({ normal: n, view: v, sunDir, sunColor, sky, medium, optics, thickness, sunPath, turbid, phaseG, ambient, behind, behindIn, ior, bodyView, sunEnters, leaves });
    if (debug) return { refl: mirrored, glint, through: own.through, scattered: own.scattered, body: own.body }[debug];
    return mirrored.add(glint).add(own.color);
  };
  let water = waterOf(normal, variance);
  if (below) {
    const W = visibleWeight({ normal: below.facet ?? normal, geometric: below.normal, view: v, variance: below.variance, wind }), out = water.toVar();
    // (where the weight is 1 to within a percent, as seen from overhead, the pixel's own light is the answer: the mean is
    // not drawn)
    If(abs(W.sub(1)).greaterThan(0.01), () => {
      const mean = waterOf(below.normal, variance.add(below.variance));
      out.assign(max(mean.add(water.sub(mean).mul(W)), vec3(0)));
    });
    water = out;
  }
  if (!foam || debug) return water;
  return mix(water, foam.color, clamp(foam.cover, 0, 1));
}
