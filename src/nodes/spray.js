// Spray and mist for a page (three.js TSL; browser-safe: import from 'daedala/nodes/spray'): water torn off a breaking crest
// as droplets and blown by the wind, drawn as light catching them.
//
// The droplets fly on daedala/solvers/particles (gravity, the wind, the sea's surface). Each carries its radius (in its
// extra.x), and the air's drag on it is the standard drag of a sphere: a relaxation rate toward the air's velocity of
// 18 mu / (rho_w d^2) times Schiller and Naumann's correction (1 + 0.15 Re^0.687) for the Reynolds number of its speed
// through the air (Re = rho_a |u - v| d / mu; valid to Re ~ 1000: drops up to about 2 mm across fall at the speeds measured
// for raindrops (Gunn and Kinzer 1949) within a few per cent, larger ones flatten and fall slower than a sphere would). So a 50-micron mist droplet follows
// the wind within a few hundredths of a second, a millimetre drop flies on for a second or so and falls at about 4 m/s:
// an offshore wind feathers the fine spray back off a crest in a plume while the heavy drops arc forward and fall.
//
// Drawn as light, not as spheres: a droplet much smaller than a pixel shows the light it scatters toward the eye over the
// pixels it crosses during the frame's exposure. A sphere of water scatters about twice its cross-section (half of it by
// diffraction in a lobe too narrow to see, the rest by refraction and reflection), forward-peaked: lit from behind, spray
// glows; with the sun at the eye's back it is dim. The phase used here is Mie's
// for water drops of 30 to 150 microns without diffraction's lobe (miePhaseJS). Each droplet's quad is
// drawn out along its motion on screen during the exposure (motion blur), at least a pixel and a half wide, its light
// spread over it so the total is right whatever its size on screen; mist is drawn as soft puffs growing as they spread.
//
// dragRateJS(radius, relSpeed) -> 1/s; miePhaseJS(cos) -> sr^-1 (plain JS, for checks)
// createSpray(renderer, { count, wind: (p, t) -> TSL vec3 (the air), level: (xz) -> TSL water level (drops landing in it
//   die), ground, kind (0 drops, 1 mist) }) -> { particles, emitter(fn, opts), step(dt), U }
//   (emitter's fn(k, rand) returns { chance, at, velocity, radius } as for daedala/solvers/particles' emitter, plus radius)
// sprayMesh(spray, { env: { sunDir, sunColor, ambient }, look: 'drops' | 'mist', shutter (s, 1/250), opacity, sunLight:
//   (p) -> TSL vec3 (the sun's light at p: shadow, 1 by default), sceneViewZ: (uv) -> the scene's view z there (for a mesh
//   drawn in a pass of its own: a particle behind the scene is left out) }) -> THREE.Mesh
import * as THREE from 'three/webgpu';
import { Fn, If, Discard, acos, uniformArray, int, float, vec2, vec3, vec4, max, min, abs, pow, exp, sqrt, length, normalize, dot, clamp, smoothstep, mix, select, instanceIndex, positionGeometry, cameraViewMatrix, cameraProjectionMatrix, cameraPosition, uniform, screenSize, screenUV, uv, varying } from 'three/tsl';
import { createParticles } from '../solvers/particles.js';
import { hgPhase, hgPhaseJS } from './sea.js';

const MU = 1.8e-5, RHO_A = 1.2, RHO_W = 1000;
/** The air's drag on a water droplet of radius r (m) moving at rel (m/s) through it, as a relaxation rate (1/s). */
export function dragRateJS(r, rel) { const d = 2 * r, Re = RHO_A * Math.abs(rel) * d / MU; return 18 * MU / (RHO_W * d * d) * (1 + 0.15 * Math.pow(Re, 0.687)); }
// A puff of droplets (optical depth tau through it, no absorption, phase function HG g 0.85) lit by a beam: the share
// scattered once (tau e^-tau), the share scattered more than once (1 - e^-tau - tau e^-tau), and of all it scatters what
// leaves back toward the beam (R) and on through it (T = 1 - e^-tau - R): once-scattered light by the phase function's back
// hemisphere share (b1, exact for HG), the rest diffusely by k (1 - g) tau / (1 + k (1 - g) tau), the two-stream form with
// k 0.45 fitted to a photon count through slabs of tau 0.5 to 6 (test/unit/spray.test.js: R within 0.02 + 15 %, T within
// 0.03 of the count)
const PUFF_G = 0.85, PUFF_K = 0.45, PUFF_B1 = (1 - PUFF_G) / (2 * PUFF_G) * ((1 + PUFF_G) / Math.sqrt(1 + PUFF_G * PUFF_G) - 1);
export function puffScatterJS(tau) {
  const e = Math.exp(-tau), once = tau * e, multi = 1 - e - once, x = PUFF_K * (1 - PUFF_G) * tau, Rd = x / (1 + x);
  const R = once * PUFF_B1 + multi * Rd, T = 1 - e - R;
  return { once, multi, R, T, multiR: multi * Rd, multiT: multi * (1 - Rd) };
}
export function puffScatter(tau) {
  const e = exp(tau.negate()), once = tau.mul(e), multi = float(1).sub(e).sub(once), x = tau.mul(PUFF_K * (1 - PUFF_G)), Rd = x.div(x.add(1));
  const R = once.mul(PUFF_B1).add(multi.mul(Rd));
  return { once, multi, R, scattered: float(1).sub(e), multiR: multi.mul(Rd), multiT: multi.mul(float(1).sub(Rd)) };
}
// The light a droplet scatters, by Mie's theory for water spheres (Bohren and Huffman 1983, chapter 4; refractive index 1.334 at 550 nm, Hale
// and Querry 1973), radii 30 to 150 microns spread evenly in their logarithm, each weighted by the light it scatters; per steradian, every 5 degrees
// from the light's way on (0) to back (180), each the mean over 5 degrees. The half of the light that diffraction sends on within about a degree is
// left out: it goes on as if nothing had met it, so this holds 0.51 of the whole. Drops of 0.1 to 0.5 mm have the same curve but for the rainbow.
const MIE = [1.48, 0.845, 0.548, 0.43, 0.327, 0.253, 0.183, 0.132, 0.0971, 0.0662, 0.0459, 0.0291, 0.0185, 0.0107, 0.00589, 0.00311, 0.00192, 0.00141, 0.00121, 0.00108, 0.00107, 0.00109, 0.00113, 0.00141, 0.00208, 0.00409, 0.00367, 0.00296, 0.0247, 0.0151, 0.011, 0.00822, 0.006, 0.00514, 0.00458, 0.00469, 0.0355];
export const miePhaseJS = c => { const u = Math.acos(Math.max(-1, Math.min(1, c))) * 36 / Math.PI, i = Math.min(35, Math.floor(u)), f = u - i; return MIE[i] ** (1 - f) * MIE[i + 1] ** f; };
const miePhase = c => { const T = uniformArray(MIE.map(Math.log), 'float'), u = acos(clamp(c, -1, 1)).mul(36 / Math.PI).toVar(), i = min(int(u), 35).toVar(); return exp(mix(T.element(i), T.element(i.add(1)), u.sub(float(i)))); };

export function createSpray(renderer, o = {}) {
  const wind = o.wind ?? (() => vec3(0));
  const particles = createParticles(renderer, {
    count: o.count ?? 65536, gravity: 9.81, drag: 0, extra: true, windNode: (p, t) => wind(p, t),
    ...(o.ground ? { groundNode: o.ground, onGround: 'die' } : {}),
    ...(o.level ? { landing: { level: p => o.level(p.xz) } } : {}),
    // (drag toward the air by each droplet's radius: Stokes with Schiller and Naumann's correction. A mist droplet relaxes to
    // the air in about a hundredth of a second, far inside a frame's step, where an explicit step overshoots and grows
    // without bound (k dt > 2); so the step is the exact solution for that drag rate held over the step, gravity with it:
    // v -> w_g + (v - w_g) e^(-k dt), w_g = w + g / k (the air's velocity plus the droplet's fall speed through it), handed
    // to the solver as the acceleration that gives it)
    forceNode: (p, v, kind, age, ex) => {
      const r = max(ex.x, 1e-6), d = r.mul(2), w = wind(p, particles.U.time), rel = length(w.sub(v));
      const Re = rel.mul(d).mul(RHO_A / MU), k = float(18 * MU / RHO_W).div(d.mul(d)).mul(float(1).add(pow(Re.max(1e-6), 0.687).mul(0.15))).max(1e-3);
      const dt = particles.U.dt.max(1e-6), g = vec3(0, -9.81, 0), wg = w.add(g.div(k));
      const vNext = wg.add(v.sub(wg).mul(exp(k.mul(dt).negate())));
      return vec4(vNext.sub(v).div(dt).sub(g), 0);
    },
  });
  const emitter = (fn, opts) => particles.emitter((k, rand) => { const e = fn(k, rand); return { ...e, extra: vec4(e.radius ?? float(0.0005), rand(5), 0, 0) }; }, opts);
  return { particles, emitter, step: dt => particles.step(dt), U: particles.U, count: particles.count };
}

// Each particle is a parcel of droplets (there are far more droplets in a breaker's spray than particles a page can carry):
// `weight` droplets for drops (spread over the parcel's quad), and for mist a puff holding `droplets` droplets (a range,
// by the particle's own random number) whose optical depth falls as the puff spreads: chosen so a fresh plume at a crest
// is of optical depth one or more over its first half metre (10^7 to 10^8 droplets of 30 to 150 microns: 0.02 to 0.2 kg
// of water a puff; a big plunging breaker keeps of the order of a tonne of spray in the air along its crest), thinning to
// haze as it drifts.
export function sprayMesh(spray, { env, look = 'drops', shutter = 1 / 250, opacity = 1, sunLight = null, minPixels = 1.5, maxPixels = 160, mistGrowth = 0.6, weight = 200, droplets = [2e7, 1.2e8], sceneViewZ = null } = {}) {
  const P = spray.particles, { pos, vel, extra } = P.buffers, N = P.count;
  const geo = new THREE.PlaneGeometry(1, 1);
  // (the colour below is the light the particle adds, whole. With `premultipliedAlpha` three.js would multiply it by the alpha once more, and a
  // puff that takes a tenth of the light behind it would add a tenth of its own: dark smudges before a bright sky)
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, premultipliedAlpha: false });
  const U = { shutter: uniform(shutter), opacity: uniform(opacity) };
  const p4 = pos.element(instanceIndex), v4 = vel.element(instanceIndex), ex = extra.element(instanceIndex);
  const alive = v4.w.greaterThan(0), r = max(ex.x, 1e-6), age = p4.w;
  // (the quad in view space: at the droplet, drawn out along its motion on screen during the exposure, at least minPixels
  // wide; a mist puff grows as it spreads)
  const cv = cameraViewMatrix.mul(vec4(p4.xyz, 1)).xyz, vv = cameraViewMatrix.mul(vec4(v4.xyz, 0)).xyz;
  const pix = cv.z.negate().mul(2).div(cameraProjectionMatrix.element(1).y).div(screenSize.y);   // (metres a pixel at that depth)
  // (a mist puff never wider than maxPixels on screen: puffs drifting past the camera would fill it many times over)
  const radius = look === 'mist' ? float(0.05).add(age.mul(mistGrowth)).max(pix.mul(2)).min(pix.mul(maxPixels * 0.5)) : r.max(pix.mul(minPixels * 0.5));
  const run = vv.xy.mul(U.shutter), runL = length(run), ax = select(runL.greaterThan(1e-6), run.div(max(runL, 1e-6)), vec2(1, 0)), ay = vec2(ax.y.negate(), ax.x);
  const corner = positionGeometry.xy;   // (-0.5 .. 0.5)
  const off = ax.mul(corner.x.mul(runL.add(radius.mul(2)))).add(ay.mul(corner.y.mul(radius.mul(2))));
  const viewPos = select(alive, cv.add(vec3(off, 0)), vec3(0, 0, 1e6));
  mat.vertexNode = cameraProjectionMatrix.mul(vec4(viewPos, 1));
  // the light: the sun's, scattered by the phase toward the eye, and the sky's (a droplet scatters about twice its
  // cross-section); spread over the quad's area so the total is the droplet's
  const V = normalize(cameraPosition.sub(p4.xyz)), cosS = dot(normalize(env.sunDir), V.negate());
  const sunL = sunLight ? sunLight(p4.xyz) : vec3(1);
  // (a parcel's drops are spread over a few tens of centimetres: from afar they share a pixel and add up; near the camera
  // they would be separate specks, so a near parcel stands for one drop, not a single bright streak of all of them)
  const wEff = mix(float(1), float(weight), smoothstep(4, 30, cv.z.negate()));
  const share = varying(float(Math.PI * 2).mul(wEff).mul(r).mul(r).div(max(runL.add(radius.mul(2)).mul(radius.mul(2)), 1e-12)).min(1));
  // (the sky's light of a drop is what its surfaces reflect, the 0.1 it takes from the light behind it below; the rest it bends on is that light)
  const lightD = env.sunColor.mul(sunL).mul(miePhase(cosS)).add(env.ambient.mul(0.05 / Math.PI)).mul(2);
  const c = uv().sub(0.5).mul(2), edge = varying(float(0));
  void edge;
  if (look === 'mist') {
    // a puff of fine droplets: its optical depth falls as it spreads (its water over a growing disc), gaussian across
    const tau = varying(float(Math.PI * 2).mul(r).mul(r).mul(mix(float(droplets[0]), float(droplets[1]), ex.y)).div(max(radius.mul(radius).mul(Math.PI), 1e-6)).min(6));
    // (what a puff takes from the light behind it is its transport optical depth, tau (1 - g): droplets send most of what
    // they scatter only a few degrees on, so in front of a bright, extended background (the sky by a low sun) that light
    // comes on toward the eye nearly as it was, and the puff brightens the view by its own scattering instead of dimming it)
    const prof = exp(dot(c, c).mul(-3)), fade = U.opacity.mul(smoothstep(0, 0.15, age)).mul(smoothstep(v4.w, v4.w.mul(0.6), age));
    // (a puff's light, single and multiple scattering (puffScatter): the sun's light it scatters once by the droplets'
    // phase function (Mie for water droplets of 10 to 150 microns: forward, g 0.85, a tenth taken isotropic), and the light
    // scattered more than once leaving it diffusely, mostly on through it (T) and partly back toward the sun (R), weighted by
    // which side the eye is on; the sky's light about evenly; and what it takes from the light behind it: what it sends back,
    // R (the rest of what it scatters goes on toward the eye nearly as it came, droplets scattering mostly a few degrees))
    // (the sky's light is only the share R sent back from the eye's side: what comes on through the puff is in the light behind it,
    // kept but for R. So a puff in an even sky cannot be seen, as nothing that absorbs no light can; adding all it scatters counted that twice)
    // (the light scattered more than once and sent on through the puff keeps much of its forward peak (the mean cosine after
    // n scatterings is g^n): spread by the lobe of the mean number of scatterings, about the puff's optical depth and at
    // least two, so a thick puff between the eye and a low sun glows round it as spray does; what it sends back, diffusely)
    const tp = tau.mul(prof), P = puffScatter(tp), w = cosS.mul(0.5).add(0.5), gN = pow(float(0.85), max(tp, 2));
    const lightM = env.sunColor.mul(sunL).mul(varying(miePhase(cosS)).mul(P.once).add(P.multiT.mul(hgPhase(cosS, gN))).add(P.multiR.mul(float(1).sub(w)).mul(1 / Math.PI)))
      .add(env.ambient.mul(1 / Math.PI).mul(P.R));
    mat.colorNode = vec4(lightM.mul(fade), P.R.mul(fade));
  } else {
    const prof = smoothstep(1, 0.6, length(c)), a = share.mul(prof).mul(U.opacity).mul(smoothstep(v4.w, v4.w.mul(0.85), age));
    // (what a drop takes from what is behind it: a sphere of water refracts the light behind it on toward the eye, from
    // nearby directions inverted, so against a smooth sky it removes only what its surfaces reflect away (Fresnel's few per
    // cent at each of two faces, more toward the rim): 0.1 of the light it covers, chosen; at 0.4 drops read as dark
    // scratches across a bright sky, which real spray does not)
    mat.colorNode = vec4(lightD.mul(a), a.mul(0.1));
  }
  // (drawn in a pass of its own, without the scene's depth buffer: a particle behind the scene's surface there is left out)
  // (a parcel within a couple of metres of the eye is left out, faded over 0.6 to 2.5 m: drawn as a parcel it would fill
  // the frame with one blurred puff, where the real spray there is a few drops on the lens; chosen)
  { const near = varying(smoothstep(0.6, 2.5, cv.z.negate())); mat.colorNode = mat.colorNode.mul(near); }
  // (in the colour, not as an opacity: an opacity node would stand for the colour's own premultiplied alpha)
  if (sceneViewZ) { const vz = varying(viewPos.z), col = mat.colorNode; mat.colorNode = Fn(() => { If(vz.lessThan(sceneViewZ(screenUV)), () => { Discard(); }); return col; })(); }
  mat.fog = false;
  const mesh = new THREE.InstancedMesh(geo, mat, N); mesh.frustumCulled = false; mesh.renderOrder = 4;
  mesh.userData.U = U;
  return mesh;
}
