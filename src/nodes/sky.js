// The sky's own light for a page (three.js WebGPU; browser-safe: import from 'daedala/nodes/sky'), so the haze, water and
// ambient light all agree with the sky behind them.
//
// Preetham, Shirley and Smits (1999), "A Practical Analytic Model for Daylight", as three's SkyMesh draws it (the same
// constants and the same units: SkyMesh's output before its clouds and sun disc), in two twins that give the same numbers:
//   skyRadianceJS(dir, sunDir, params?) -> [r, g, b]      plain JS (Node and pages): for colours set on the CPU
//   skyRadiance(dirNode, U) -> vec3 node                  TSL: U = { sunDir, turbidity, rayleigh, mieCoefficient,
//                                                          mieDirectionalG } (uniforms; SkyMesh's own work: skyUniforms(dome))
// Below the horizon the air's depth is held at the horizon's (as SkyMesh does), so a sky dome and anything fogged toward
//   horizonRadiance(viewDirNode, U)      the sky along a downward view (the dome's own colour just past the far edge of the
//                                        land or sea), or a little above the horizon for an upward one: the colour distant
//                                        land and sea fade into, so they meet the dome with no band at the horizon
// meet without a seam. For image-based light:
//   envDome(U, { ground, groundLight, saturation, band }) a dome of the sky above and lit ground below, for
//                                                        PMREMGenerator.fromScene (scene.environment)
//   createSkyEnvironment(renderer, U, { size, ground }) -> { texture, update() }   re-renders the environment (call when
//                                                        the sun moves; a few milliseconds each)
import * as THREE from 'three/webgpu';
import { Fn, float, vec3, vec4, uniform, acos, cos, exp, pow, max, clamp, mix, dot, normalize, positionWorld, cameraPosition, select, smoothstep } from 'three/tsl';

export const SKY_DEFAULTS = { turbidity: 2, rayleigh: 1, mieCoefficient: 0.005, mieDirectionalG: 0.8 };
const TOTAL_RAYLEIGH = [5.804542996261093e-6, 1.3562911419845635e-5, 3.0265902468824876e-5];
const MIE_CONST = [1.8399918514433978e14, 2.7798023919660528e14, 4.0790479543861094e14];
const CUTOFF = 1.6110731556870734, STEEP = 1.5, EE = 1000;

// ---- plain JS
export function skyRadianceJS(dir, sunDir, params = {}) {
  const p = { ...SKY_DEFAULTS, ...params };
  const sl = Math.hypot(...sunDir), s = sunDir.map(v => v / sl), dl = Math.hypot(...dir), d = dir.map(v => v / dl);
  const sunE = EE * Math.max(0, 1 - Math.exp(-(CUTOFF - Math.acos(Math.max(-1, Math.min(1, s[1])))) / STEEP));
  const betaR = TOTAL_RAYLEIGH.map(v => v * p.rayleigh), c = 0.2 * p.turbidity * 10e-18, betaM = MIE_CONST.map(v => 0.434 * c * v * p.mieCoefficient);
  const zen = Math.acos(Math.max(0, d[1])), inv = 1 / (Math.cos(zen) + 0.15 * Math.pow(93.885 - zen * 180 / Math.PI, -1.253));
  const sR = 8.4e3 * inv, sM = 1.25e3 * inv;
  const cosT = d[0] * s[0] + d[1] * s[1] + d[2] * s[2], cc = cosT * 0.5 + 0.5;
  const rPhase = 0.05968310365946075 * (1 + cc * cc), g = p.mieDirectionalG, g2 = g * g;
  const mPhase = 0.07957747154594767 * (1 - g2) / Math.pow(1 - 2 * g * cosT + g2, 1.5);
  const k = Math.max(0, Math.min(1, Math.pow(1 - s[1], 5)));
  return [0, 1, 2].map(i => {
    const Fex = Math.exp(-(betaR[i] * sR + betaM[i] * sM)), ratio = (betaR[i] * rPhase + betaM[i] * mPhase) / (betaR[i] + betaM[i]);
    let Lin = Math.pow(sunE * ratio * (1 - Fex), 1.5); Lin *= 1 + (Math.pow(sunE * ratio * Fex, 0.5) - 1) * k;
    return (Lin + 0.1 * Fex) * 0.04 + [0, 0.0003, 0.00075][i];
  });
}

// ---- TSL
// SkyMesh's uniforms as this module's (its sun is `sunPosition`)
export const skyUniforms = dome => ({ sunDir: dome.sunPosition, turbidity: dome.turbidity, rayleigh: dome.rayleigh, mieCoefficient: dome.mieCoefficient, mieDirectionalG: dome.mieDirectionalG });
export function createSkyUniforms(params = {}) {
  const p = { ...SKY_DEFAULTS, ...params };
  return { sunDir: uniform(new THREE.Vector3(0, 1, 0)), turbidity: uniform(p.turbidity), rayleigh: uniform(p.rayleigh), mieCoefficient: uniform(p.mieCoefficient), mieDirectionalG: uniform(p.mieDirectionalG) };
}
export function skyRadiance(dirIn, U) {
  const s = normalize(U.sunDir), d = normalize(dirIn);
  const sunE = float(EE).mul(max(0, float(1).sub(exp(float(CUTOFF).sub(acos(clamp(s.y, -1, 1))).div(STEEP).negate()))));
  const betaR = vec3(...TOTAL_RAYLEIGH).mul(U.rayleigh), betaM = vec3(...MIE_CONST).mul(float(0.434 * 0.2 * 10e-18).mul(U.turbidity)).mul(U.mieCoefficient);
  const zen = acos(max(0, d.y)), inv = float(1).div(cos(zen).add(float(0.15).mul(pow(float(93.885).sub(zen.mul(180 / Math.PI)), -1.253))));
  const Fex = exp(betaR.mul(inv.mul(8.4e3)).add(betaM.mul(inv.mul(1.25e3))).negate());
  const cosT = dot(d, s), cc = cosT.mul(0.5).add(0.5), g = U.mieDirectionalG, g2 = g.mul(g);
  const rPhase = float(0.05968310365946075).mul(cc.mul(cc).add(1));
  const mPhase = float(0.07957747154594767).mul(float(1).sub(g2)).div(pow(float(1).sub(g.mul(2).mul(cosT)).add(g2), 1.5));
  const ratio = betaR.mul(rPhase).add(betaM.mul(mPhase)).div(betaR.add(betaM));
  const Lin = pow(sunE.mul(ratio).mul(float(1).sub(Fex)), vec3(1.5)).mul(mix(vec3(1), pow(sunE.mul(ratio).mul(Fex), vec3(0.5)), clamp(pow(float(1).sub(s.y), 5), 0, 1)));
  return Lin.add(Fex.mul(0.1)).mul(0.04).add(vec3(0, 0.0003, 0.00075));
}
// the colour haze takes along a view direction: looking down (at land or sea), the sky in that very direction, which is
// what the dome shows just past the far edge of the ground (SkyMesh holds the air's depth at the horizon's below it); looking
// up, the sky a little of the way up (lift: 0..1 of the view's own elevation), so haze against the sky above the horizon is
// the sky there
export const horizonDir = (v, lift = 0.35) => vec3(v.x, select(v.y.lessThan(0), v.y, v.y.mul(lift)), v.z);
export const horizonRadiance = (v, U, lift = 0.35) => skyRadiance(horizonDir(v, lift), U);

// a dome for the environment: the sky above, below it ground of albedo `ground` lit by the sun and the sky (Lambert)
export function envDome(U, { ground = new THREE.Color(0.18, 0.17, 0.12), groundLight = uniform(new THREE.Color(1, 1, 1)), saturation = 1, band = 0.12, radius = 1000 } = {}) {
  const G = { ground: uniform(ground), light: groundLight, saturation: uniform(saturation) };
  const m = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false });
  m.colorNode = Fn(() => {
    const d = normalize(positionWorld.sub(cameraPosition));
    // (below: the ground, fading into the haze over a band under the horizon (band: its depth, in the sine of the angle),
    // the far ground as the air between makes it: what glass on a tower reflects)
    const below = mix(G.ground.mul(G.light), skyRadiance(vec3(d.x, 0, d.z), U), smoothstep(-band, 0, d.y));
    // (saturation < 1: a paler sky light, as a sky with some haze in it gives)
    const c = select(d.y.lessThan(0), below, skyRadiance(d, U)), l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    return vec4(mix(vec3(l), c, G.saturation), 1);
  })();
  m.toneMapped = false;
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 48, 24), m); mesh.frustumCulled = false;
  return { mesh, U: G };
}

// the environment: the dome rendered into a prefiltered cube map (PMREM) for scene.environment
export function createSkyEnvironment(renderer, U, { size = 128, ground, groundLight, saturation, band } = {}) {
  const scene = new THREE.Scene(), dome = envDome(U, { ground, groundLight, saturation, band }), pmrem = new THREE.PMREMGenerator(renderer);
  scene.add(dome.mesh);
  let rt = null;
  return {
    get texture() { return rt?.texture ?? null; }, dome,
    update() { rt = pmrem.fromScene(scene, 0, 0.1, 2000, { size, renderTarget: rt }); return rt.texture; },
    dispose() { rt?.dispose(); pmrem.dispose(); },
  };
}
