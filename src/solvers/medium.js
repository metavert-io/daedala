// Underwater light: water as a medium that absorbs and scatters by wavelength, for three.js TSL materials and passes.
//
// The water's inherent optical properties, 400 to 700 nm every 10 nm: pure water's absorption (Pope and Fry 1997) and
// scattering (Morel 1974), phytoplankton absorbing in the blue and the red (chlorophyll, mg/m^3), dissolved organic matter
// absorbing toward the blue (CDOM), and particles scattering (more of them, and fine sediment, in a lagoon). From these, per
// wavelength: the attenuation along a line of sight (absorption and the light scattered well aside: most is scattered
// forward and only blurs; o.forward is its share), the diffuse attenuation Kd ~ (a + b_b) / mu_d
// (what daylight loses going down), and the water's own colour (light it scatters toward an eye, at a depth). Each is
// integrated against daylight (D65) and the CIE 1931 observer (Wyman, Sloan and Shirley's fit) into linear sRGB, as a
// function of distance or depth, in a small lookup texture. Not three numbers per colour: the integral over each colour's
// band, so the reds go first and the greens drift toward blue as a band's red end dies (what a single e^-cL per channel
// cannot do).
//
// createMedium({ type: 'reef' | 'ocean' | 'lagoon' | 'coastal' | 'turbid' | 'river' (or { chl, cdom, particles, mineral }, or { measured }: PACIFIC_REEF), level
// (the surface's y), sunDir: Vector3 (toward the sun), sunColor, ior, bodyGain, maxDistance })
// -> { U, lut, cpu: { beam(L), down(d), body(d), criticalAngle, fresnel(cosI) }, beam(L), down(d), body(d), sunGain(p),
//      ambientGain(p), waterPath(p, cam), fog(color, p, cam), surfaceFromBelow({ normal, view, sky, below }),
//      shaftsAlong(origin, dir, length, light), shafts({ depth, camera }) }
//   U.murk scales every path (2: half the visibility); U.level, U.sunDir, U.sunColor, U.phaseG change live.
import * as THREE from 'three/webgpu';
import { Fn, If, Loop, float, vec2, vec3, vec4, uniform, texture, clamp, max, min, mix, exp, sqrt, pow, abs, dot, normalize, length, refract, reflect, select, smoothstep, screenUV, interleavedGradientNoise, getViewPosition, fract } from 'three/tsl';

export const LAMBDA = Array.from({ length: 31 }, (_, i) => 400 + i * 10);
// pure water absorption (1/m), Pope and Fry 1997
const AW = [0.00663, 0.00473, 0.00454, 0.00495, 0.00635, 0.00922, 0.00979, 0.0106, 0.0127, 0.015, 0.0204, 0.0325, 0.0409, 0.0434, 0.0474, 0.0565, 0.0619, 0.0695, 0.0896, 0.1351, 0.2224, 0.2644, 0.2755, 0.2916, 0.3108, 0.34, 0.41, 0.439, 0.465, 0.516, 0.624];
// daylight, D65 (relative)
const D65 = [82.75, 91.49, 93.43, 86.68, 104.86, 117.01, 117.81, 114.86, 115.92, 108.81, 109.35, 107.8, 104.79, 107.69, 104.41, 104.05, 100, 96.33, 95.79, 88.69, 90.01, 89.6, 87.7, 83.29, 83.7, 80.03, 80.21, 82.28, 78.28, 69.72, 71.61];
// kinds of water: chlorophyll (mg/m^3), CDOM absorption at 440 nm (1/m), extra particle and mineral scattering at 550 nm (1/m)
export const WATER_TYPES = {
  ocean: { chl: 0.03, cdom: 0.004, particles: 0, mineral: 0 },      // the open Pacific, Jerlov I: 50 m and more
  reef: { chl: 0.15, cdom: 0.012, particles: 0.05, mineral: 0.02 },  // a clear outer reef and its wall: 30 to 40 m
  lagoon: { chl: 0.3, cdom: 0.04, particles: 0.1, mineral: 0.45 },  // milky turquoise over white sand: 10 to 20 m
  coastal: { chl: 1.5, cdom: 0.2, particles: 0.5, mineral: 0.8 },    // green coastal water: 5 to 10 m
  turbid: { chl: 3, cdom: 0.5, particles: 2, mineral: 5 },           // stirred-up: a metre or two
  river: { chl: 4, cdom: 0.8, particles: 0.8, mineral: 1.6 },         // a lowland river: olive green and brown, a metre or so
};

/** Pacific reefs as measured (Russell, Dierssen and Hochberg 2019, Remote Sensing 11(15), 1757: 172 stations in Hawaii, on the Great Barrier Reef, in
 *  Guam and Palau, under 10 m of water): the medians over all of them, the backscattered share their average ("~0.03"). */
export const PACIFIC_REEF = { measured: { aph440: 0.030, ag440: 0.05, sg: 0.0135, bbp532: 0.008, y: 0.957, ratio: 0.03, gamma: 0.666 } };

const lobe = (l, mu, s1, s2) => { const t = (l - mu) / (l < mu ? s1 : s2); return Math.exp(-0.5 * t * t); };
const cmf = l => [1.056 * lobe(l, 599.8, 37.9, 31.0) + 0.362 * lobe(l, 442.0, 16.0, 26.7) - 0.065 * lobe(l, 501.1, 20.4, 26.2),
  0.821 * lobe(l, 568.8, 46.9, 40.5) + 0.286 * lobe(l, 530.9, 16.3, 31.1), 1.217 * lobe(l, 437.0, 11.8, 36.0) + 0.681 * lobe(l, 459.0, 26.0, 13.8)];
const toRGB = ([X, Y, Z]) => [3.2406 * X - 1.5372 * Y - 0.4986 * Z, -0.9689 * X + 1.8758 * Y + 0.0415 * Z, 0.0557 * X - 0.204 * Y + 1.057 * Z];
const WHITE = (() => { const s = [0, 0, 0]; LAMBDA.forEach((l, i) => { const c = cmf(l); for (let k = 0; k < 3; k++) s[k] += D65[i] * c[k]; }); return toRGB(s); })();
// a spectrum (a value per wavelength, as a factor on daylight) as linear sRGB, daylight itself being (1, 1, 1)
export function rgbOf(f) {
  const s = [0, 0, 0]; LAMBDA.forEach((l, i) => { const v = f(i, l), c = cmf(l); for (let k = 0; k < 3; k++) s[k] += D65[i] * v * c[k]; });
  return toRGB(s).map((v, k) => Math.max(v / WHITE[k], 0));
}

// the water's optical properties per wavelength (1/m)
export function spectrum(type = 'reef', forward = 0.8) {
  const w = typeof type === 'string' ? WATER_TYPES[type] : { chl: 0.08, cdom: 0.008, particles: 0, mineral: 0, ...type };
  if (!w) throw new Error(`medium: no water type '${type}' (${Object.keys(WATER_TYPES).join(', ')})`);
  // (measured: water as an instrument gives it, not a kind: { aph440, ag440 (phytoplankton's and dissolved matter's absorption at
  // 440 nm, 1/m), sg (the dissolved matter's slope, 1/nm), bbp532 (the particles' backscattering at 532 nm, 1/m), y (its slope: a
  // power of the wavelength), ratio (the share of the particles' scattering that goes back), gamma (their scattering's
  // slope) })
  const m = w.measured, C = Math.max(w.chl, 1e-4), shape = l => Math.exp(-(((l - 440) / 38) ** 2)) + 0.45 * Math.exp(-(((l - 490) / 30) ** 2)) + 0.42 * Math.exp(-(((l - 675) / 18) ** 2)) + 0.12;
  if (m) return LAMBDA.map((l, i) => {
    const bw = 0.00288 * Math.pow(l / 500, -4.32), a = AW[i] + m.aph440 * shape(l) / shape(440) + m.ag440 * Math.exp(-m.sg * (l - 440)), b = bw + m.bbp532 / m.ratio * Math.pow(532 / l, m.gamma), bb = 0.5 * bw + m.bbp532 * Math.pow(532 / l, m.y);
    return { l, a, b, bb, c: a + b, view: a + b * (1 - forward), Kd: 1.08 * (a + bb) / 0.86 };
  });
  return LAMBDA.map((l, i) => {
    // phytoplankton: peaks at 440 and 675 nm, a shoulder at 490 (shapes after Bricaud et al. 1998; amplitude ~ C^0.65)
    const aph = 0.055 * Math.pow(C, 0.65) * shape(l);
    const ag = w.cdom * Math.exp(-0.0145 * (l - 440));
    const bw = 0.00288 * Math.pow(l / 500, -4.32);
    const bp = 0.3 * Math.pow(C, 0.62) * (550 / l) + w.particles * (550 / l) + w.mineral * Math.pow(550 / l, 0.4);
    const a = AW[i] + aph + ag, b = bw + bp, bb = 0.5 * bw + 0.012 * bp + 0.019 * w.mineral * Math.pow(550 / l, 0.4);
    // (what a line of sight loses: absorption, and the part of the scattering that turns light well away; most of it is
    // scattered within a few degrees, blurring an image rather than taking its light: forward, the share that stays)
    return { l, a, b, bb, c: a + b, view: a + b * (1 - forward), Kd: 1.08 * (a + bb) / 0.86 };
  });
}

export function createMedium(o = {}) {
  const sp = spectrum(o.type ?? 'reef', o.forward ?? 0.8), ior = o.ior ?? 1.333, N = 256, LMAX = o.maxDistance ?? 240, bodyGain = o.bodyGain ?? 1;
  // the lookups, every metre-ish (squared spacing: finer near the eye): beam transmittance, downwelling transmittance, the
  // water's colour at a depth (looking level, for daylight at the surface), as rows
  const Lof = u => u * u * LMAX;
  const beamC = L => rgbOf(i => Math.exp(-sp[i].view * L)), downC = d => rgbOf(i => Math.exp(-sp[i].Kd * d));
  // the colour of the water (radiance it scatters toward an eye, at saturation): daylight reaching that depth, the share
  // scattered (b / c: a long line of sight in it is all scattered light), the share of that sent sideways (a forward-peaked
  // phase function sends only some), and the backscatter's part (bb) for light from above
  const bodyC = d => rgbOf(i => Math.exp(-sp[i].Kd * d) * (0.06 * sp[i].b + 1.2 * sp[i].bb) / sp[i].view * 3.2 * bodyGain);
  const rows = [beamC, downC, bodyC], data = new Uint16Array(N * rows.length * 4);
  const table = rows.map(f => Array.from({ length: N }, (_, j) => f(Lof(j / (N - 1)))));
  table.forEach((row, r) => row.forEach((v, j) => { const q = (r * N + j) * 4; for (let k = 0; k < 3; k++) data[q + k] = THREE.DataUtils.toHalfFloat(v[k]); data[q + 3] = THREE.DataUtils.toHalfFloat(1); }));
  const lut = new THREE.DataTexture(data, N, rows.length, THREE.RGBAFormat, THREE.HalfFloatType);
  lut.magFilter = lut.minFilter = THREE.LinearFilter; lut.wrapS = lut.wrapT = THREE.ClampToEdgeWrapping; lut.needsUpdate = true;
  const cpuAt = (r, L) => { const u = Math.min(Math.sqrt(Math.max(L, 0) / LMAX), 1) * (N - 1), j = Math.min(Math.floor(u), N - 2), t = u - j; return [0, 1, 2].map(k => table[r][j][k] * (1 - t) + table[r][j + 1][k] * t); };
  // scattering per metre as colours (for the light shafts), and the eye's beam attenuation at mid-green (visibility)
  const bRGB = rgbOf(i => sp[i].b), cGreen = sp[15].view;
  const sun = o.sunDir ?? new THREE.Vector3(0.3, 0.9, 0.2);
  const U = {
    level: uniform(o.level ?? 0), murk: uniform(o.murk ?? 1), sunDir: uniform(sun.clone().normalize()), sunColor: uniform(o.sunColor ?? new THREE.Color(1, 1, 1)),
    phaseG: uniform(o.phaseG ?? 0.82), shaftGain: uniform(o.shaftGain ?? 1), bodyLight: uniform(o.bodyLight ?? new THREE.Color(1, 1, 1)), scatter: uniform(new THREE.Vector3(...bRGB)),
  };
  const at = (row, L) => texture(lut, vec2(sqrt(clamp(L.mul(U.murk).div(LMAX), 0, 1)).mul((N - 1) / N).add(0.5 / N), (row + 0.5) / rows.length)).rgb;
  const beam = L => at(0, L), down = d => at(1, d), body = d => at(2, d);
  // the refracted sun's path down: depth / cos of its angle under water
  const sunMu = () => { const sy = max(U.sunDir.y, 0.02), s = sqrt(float(1).sub(sy.mul(sy))).div(ior); return sqrt(float(1).sub(s.mul(s))); };
  const depthOf = p => max(U.level.sub(p.y), 0);
  // the sun's and the sky's light at a point under water (multiply a light's colour by these; 1 above the surface)
  const sunGain = p => down(depthOf(p).div(sunMu()));
  const ambientGain = p => down(depthOf(p).mul(1.2));
  // how much of the line from the camera to p runs through water (the surface taken as level at U.level), and the depth
  // the light it scatters toward the eye comes from
  const waterPath = (p, cam, camUnder = null) => {
    const L = length(p.sub(cam)), cy = cam.y.sub(U.level), py = p.y.sub(U.level);
    const under = camUnder ?? cy.lessThan(0);
    const t = clamp(cy.negate().div(py.sub(cy).add(select(py.sub(cy).abs().lessThan(1e-5), float(1e-5), float(0)))), 0, 1);
    const frac = select(under, select(py.lessThan(0), float(1), t), select(py.lessThan(0), float(1).sub(t), float(0)));
    // (the light scattered toward the eye comes mostly from the nearer stretch of the line: its depth weighs most)
    const len = L.mul(frac), near = select(under, cy.negate(), float(0)), far = max(py.negate(), 0), w = min(float(0.5), float(6).div(max(len, 1)));
    return { length: len, depth: near.add(far.sub(near).mul(w)) };
  };
  // what an eye sees of a colour at p through the water: dimmed and tinted by the beam, the water's own colour in its place
  const fog = (color, p, cam, camUnder = null) => {
    const w = waterPath(p, cam, camUnder), T = beam(w.length), V = normalize(p.sub(cam));
    // toward the sun the water glows (forward scattering): Henyey-Greenstein about the refracted sun
    const g = U.phaseG, cs = dot(V, normalize(vec3(U.sunDir.x.div(ior), sunMu(), U.sunDir.z.div(ior)))), hg = float(1).sub(g.mul(g)).div(pow(float(1).add(g.mul(g)).sub(g.mul(cs).mul(2)), 1.5)).mul(0.08);
    const glow = body(w.depth).mul(U.bodyLight).mul(hg.mul(0.6).add(0.75));
    return color.mul(T).add(glow.mul(vec3(1).sub(T)));
  };
  // the surface seen from below: Snell's window (the sky squeezed into a cone of 97 degrees overhead, dimmer toward its rim as
  // more is reflected) and, outside it, total internal reflection (the water below, mirrored)
  const surfaceFromBelow = ({ normal, view, sky, below }) => {
    const n = normal.negate(), i = normalize(view);   // n faces down into the water; i from the eye up to the surface
    const cosI = clamp(dot(i, n).negate(), 0, 1), sinT2 = float(ior * ior).mul(float(1).sub(cosI.mul(cosI)));
    const tir = sinT2.greaterThan(1);
    const cosT = sqrt(max(float(1).sub(sinT2), 0));
    // Fresnel (unpolarised), water to air
    const rs = float(ior).mul(cosI).sub(cosT).div(float(ior).mul(cosI).add(cosT)), rp = cosI.sub(float(ior).mul(cosT)).div(cosI.add(float(ior).mul(cosT)));
    const F = select(tir, float(1), rs.mul(rs).add(rp.mul(rp)).mul(0.5));
    // (past the critical angle refract() has nothing to give: the sky is not looked up there, it would be NaN)
    const refl = reflect(i, n), out = select(tir, refl, refract(i, n, ior).add(vec3(0, 1e-5, 0)));
    return mix(sky(normalize(out)), below(refl), F);
  };
  // light scattered toward the eye along a line through the water: the light at each point (the sun's, as dimmed to its depth,
  // times light(q), e.g. the caustics' gain), the forward-peaked phase, and what is lost on the way back to the eye
  const shaftsAlong = (origin, dir, len, light, steps = 24, jitter = float(0.5)) => {
    const acc = vec3(0).toVar(), ds = len.div(steps), g = U.phaseG;
    const sd = normalize(vec3(U.sunDir.x.div(ior), sunMu(), U.sunDir.z.div(ior)));
    const cs = dot(dir, sd), hg = float(1).sub(g.mul(g)).div(pow(float(1).add(g.mul(g)).sub(g.mul(cs).mul(2)), 1.5)).div(4 * Math.PI);
    Loop(steps, ({ i }) => {
      const s = float(i).add(jitter).mul(ds), q = origin.add(dir.mul(s));
      If(q.y.lessThan(U.level), () => { acc.addAssign(sunGain(q).mul(light(q)).mul(beam(s))); });
    });
    return acc.mul(ds).mul(U.scatter).mul(U.murk).mul(hg).mul(U.sunColor).mul(U.shaftGain);
  };
  // the shafts as a screen pass: for each pixel, along the line from the camera to what it sees (as far as maxDistance)
  const cam = { pos: uniform(new THREE.Vector3()), projInv: uniform(new THREE.Matrix4()), world: uniform(new THREE.Matrix4()), frame: uniform(0) };
  const shafts = ({ depth, light = () => vec3(1), steps = 24, maxDistance = 60 }) => Fn(() => {
    const d = depth.sample(screenUV).r, vp = getViewPosition(screenUV, d, cam.projInv), wp = cam.world.mul(vec4(vp, 1)).xyz;
    const toP = wp.sub(cam.pos), L = min(length(toP), maxDistance), dir = toP.div(max(length(toP), 1e-4));
    // only the stretch under water: from the eye to the surface when looking up from below
    const up = cam.pos.y.lessThan(U.level), toSurf = U.level.sub(cam.pos.y).div(select(dir.y.abs().lessThan(1e-4), float(1e-4), dir.y));
    const len = select(up, select(dir.y.greaterThan(0), min(L, toSurf), L), float(0));
    // (the jitter moves every frame, so temporal anti-aliasing averages its noise away)
    return shaftsAlong(cam.pos, dir, len, light, steps, fract(interleavedGradientNoise(screenUV.mul(vec2(1920, 1080))).add(cam.frame.mul(0.618034))));
  })();
  const setCamera = c => { cam.pos.value.copy(c.position); cam.projInv.value.copy(c.projectionMatrixInverse); cam.world.value.copy(c.matrixWorld); cam.frame.value = (cam.frame.value + 1) % 1000; };

  const criticalAngle = Math.asin(1 / ior);
  const fresnel = cosI => { const s2 = ior * ior * (1 - cosI * cosI); if (s2 > 1) return 1; const ct = Math.sqrt(1 - s2), rs = (ior * cosI - ct) / (ior * cosI + ct), rp = (cosI - ior * ct) / (cosI + ior * ct); return (rs * rs + rp * rp) / 2; };
  return {
    U, lut, spectrum: sp, ior, cam, setCamera,
    // the eye's visibility: where a black target fades to 2% contrast against the water at mid-green (m)
    visibility: Math.log(50) / cGreen,
    cpu: { beam: L => cpuAt(0, L), down: d => cpuAt(1, d), body: d => cpuAt(2, d), criticalAngle, fresnel, scatter: bRGB },
    beam, down, body, sunGain, ambientGain, waterPath, fog, surfaceFromBelow, shaftsAlong, shafts,
  };
}
