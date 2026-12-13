// Liquid Lab's look: the sky (three's SkyMesh, with Daedala's sky light for the environment and the haze), the sun, the
// picture (reflections in screen space, temporal anti-aliasing, a little bloom) and the materials of the tank, the cliff and
// the pier, all procedural (TSL): no textures are loaded.
import * as THREE from 'three/webgpu';
import {
  Fn, pass, mrt, output, normalView, packNormalToRGB, unpackRGBToNormal, metalness, roughness, velocity, sample, vec2, vec3, vec4, float, color,
  positionWorld, normalWorld, floor, fract, mix, smoothstep, mx_noise_float, abs, max, min, clamp, attribute, fog, rangeFogFactor, cameraPosition, normalize, sin, dot, bumpMap,
} from 'three/tsl';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { SkyMesh } from 'three/addons/objects/SkyMesh.js';
import { skyUniforms, createSkyEnvironment, horizonRadiance } from 'daedala/nodes/sky';

// ---------------------------------------------------------------- sky, sun, environment, haze
// sun: [azimuth, elevation] in degrees (azimuth from +x toward +z); fogFrom/fogTo: the haze's range (m)
export function skyAndSun(app, { sun = [-40, 35], turbidity = 2.4, rayleigh = 1.8, clouds = 0.35, fogFrom = 80, fogTo = 600, shadow = null, sunIntensity = 2.6, envIntensity = 0.6, hemi = 0.25 } = {}) {
  const { scene, renderer } = app;
  const az = sun[0] * Math.PI / 180, el = sun[1] * Math.PI / 180, dir = new THREE.Vector3(Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az));
  const sky = new SkyMesh(); sky.scale.setScalar(4500); sky.frustumCulled = false;
  sky.turbidity.value = turbidity; sky.rayleigh.value = rayleigh; sky.mieCoefficient.value = 0.004; sky.mieDirectionalG.value = 0.85;
  sky.sunPosition.value.copy(dir); sky.cloudCoverage.value = clouds; sky.cloudDensity.value = 0.35; sky.cloudElevation.value = 0.55;
  scene.add(sky); scene.background = null;
  const U = skyUniforms(sky);
  const env = createSkyEnvironment(renderer, U, { size: 128, ground: new THREE.Color(0.2, 0.19, 0.17), saturation: 0.9 });
  scene.environment = env.update(); scene.environmentIntensity = envIntensity;
  // the haze toward the horizon in the sky's own colour there
  scene.fogNode = fog(horizonRadiance(normalize(positionWorld.sub(cameraPosition)), U).mul(0.62), rangeFogFactor(fogFrom, fogTo));
  // the sun (its colour warmer the lower it stands), and the sky's fill
  const sunLight = new THREE.DirectionalLight(new THREE.Color().setHSL(0.09, 0.55, 0.5 + 0.4 * Math.min(1, sun[1] / 45)), sunIntensity);
  sunLight.position.copy(dir).multiplyScalar(30);
  scene.add(sunLight, sunLight.target);
  if (shadow) {
    sunLight.castShadow = true; sunLight.shadow.mapSize.set(2048, 2048); sunLight.shadow.bias = -0.0004; sunLight.shadow.normalBias = 0.02;
    Object.assign(sunLight.shadow.camera, { left: -shadow.r, right: shadow.r, top: shadow.r, bottom: -shadow.r, near: 1, far: 80 });
    sunLight.target.position.set(...shadow.at); sunLight.position.copy(dir).multiplyScalar(30).add(sunLight.target.position);
  }
  scene.add(new THREE.HemisphereLight(0xdfe8f5, 0x6a5a48, hemi));
  return { sky, sun: sunLight, dir, U };
}

// ---------------------------------------------------------------- the picture
// the scene with normals and gloss for reflections in screen space, a little bloom, then temporal anti-aliasing
export function picture(app, { ssr: on = true, maxDistance = 6, thickness = 0.05, strength = 0.6, bloomStrength = 0.12 } = {}) {
  const { post, scenePass, camera } = app;
  scenePass.setMRT(mrt({ output, normal: packNormalToRGB(normalView), metalrough: vec2(metalness, roughness), velocity }));
  const colorT = scenePass.getTextureNode('output'), depthT = scenePass.getTextureNode('depth'), normalT = scenePass.getTextureNode('normal'), mrT = scenePass.getTextureNode('metalrough'), velT = scenePass.getTextureNode('velocity');
  let lit = colorT.rgb;
  if (on) {
    const refl = ssr(colorT, depthT, sample(c => unpackRGBToNormal(normalT.sample(c))), { metalnessNode: mrT.r, roughnessNode: mrT.g, reflectNonMetals: true, camera });
    refl.maxDistance.value = maxDistance; refl.thickness.value = thickness; refl.resolutionScale = 0.6;
    lit = lit.add(refl.rgb.mul(mrT.g.oneMinus().pow(2.5).mul(strength)));
  }
  const b = bloomStrength > 0 ? bloom(vec4(lit, 1), bloomStrength, 0.5, 0.92) : null;
  const out = b ? vec4(lit.add(b.rgb), 1) : vec4(lit, 1);
  post.outputNode = traa(out, depthT, velT, camera);
}

// ---------------------------------------------------------------- materials
const n3 = (p, f) => mx_noise_float(p.mul(f));
// pool tiles: 10 cm squares in two blues and white with grout lines, each tile its own shade
export function tilesMaterial() {
  const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.35 });
  m.colorNode = Fn(() => {
    const p = positionWorld.xz.mul(10), cell = floor(p), f = fract(p), h = fract(sin(dot(cell, vec2(12.9898, 78.233))).mul(43758.5453));
    const grout = smoothstep(0.035, 0.06, min(min(f.x, f.y), min(f.x.oneMinus(), f.y.oneMinus())));
    const band = fract(cell.x.mul(0.5)).greaterThan(0.25).select(1, 0).add(fract(cell.y.mul(0.5)).greaterThan(0.25).select(1, 0)).mod(2);
    const tile = mix(color(0x3e9cc0), color(0xe9f1f2), band.mul(0.75).add(0.05)).mul(float(0.92).add(h.mul(0.1)));
    return mix(color(0x8a9597), tile, grout);
  })();
  m.roughnessNode = mix(float(0.75), float(0.25), smoothstep(0.035, 0.06, min(min(fract(positionWorld.x.mul(10)), fract(positionWorld.z.mul(10))), min(fract(positionWorld.x.mul(10)).oneMinus(), fract(positionWorld.z.mul(10)).oneMinus()))));
  return m;
}
// cast concrete, mottled, the marks of its formwork boards in bands, a little darker low down
export function concreteMaterial(base = 0xb9b3a8) {
  const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.88 });
  const n = n3(positionWorld, 2.3).mul(0.5).add(n3(positionWorld, 9.1).mul(0.25)).add(n3(positionWorld, 31).mul(0.12));
  const board = fract(positionWorld.y.div(0.15)), seam = smoothstep(0.0, 0.04, board).mul(smoothstep(1.0, 0.96, board)), plank = fract(sin(floor(positionWorld.y.div(0.15)).mul(78.233)).mul(43758.5));
  m.colorNode = color(base).mul(float(0.9).add(n.mul(0.18))).mul(float(0.95).add(plank.mul(0.06))).mul(mix(float(0.86), float(1), seam)).mul(mix(float(0.82), float(1), smoothstep(-0.4, 0.4, positionWorld.y)));
  return m;
}
// paving round the tank: 1.2 m slabs with joints, weathered
export function pavingMaterial() {
  const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.92 });
  m.colorNode = Fn(() => {
    const p = positionWorld.xz.div(1.2), cell = floor(p), f = fract(p), h = fract(sin(dot(cell, vec2(12.9898, 78.233))).mul(43758.5453));
    const joint = smoothstep(0.003, 0.009, min(min(f.x, f.y), min(f.x.oneMinus(), f.y.oneMinus())));
    const n = n3(vec3(positionWorld.x, 0, positionWorld.z), 1.7).mul(0.5).add(n3(vec3(positionWorld.x, 0, positionWorld.z), 13).mul(0.2));
    return color(0xb8a991).mul(float(0.86).add(h.mul(0.12)).add(n.mul(0.12))).mul(mix(float(0.7), float(1), joint));
  })();
  return m;
}
export function steelMaterial(c = 0x5d6a73, rough = 0.45, metal = 0.6) { return new THREE.MeshStandardNodeMaterial({ color: c, roughness: rough, metalness: metal }); }
// glass: clear, a faint green in its edges, showing mostly where it reflects (Fresnel)
export function glassMaterial() {
  const m = new THREE.MeshStandardNodeMaterial({ color: 0xd8efe8, roughness: 0.04, metalness: 0, transparent: true, depthWrite: false, side: THREE.DoubleSide });
  const v = normalize(cameraPosition.sub(positionWorld)), c = abs(dot(normalWorld, v));
  m.opacityNode = mix(float(0.24), float(0.025), smoothstep(0.0, 0.4, c));
  return m;
}
// planed wood, a plank's grain along x
export function woodMaterial(base = 0xb07a45) {
  const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.7 });
  const g = n3(vec3(positionWorld.x.mul(0.6), positionWorld.y.mul(14), positionWorld.z.mul(14)), 1).mul(0.5).add(0.5);
  m.colorNode = color(base).mul(float(0.78).add(g.mul(0.3)));
  return m;
}
// sea-cliff rock: two tones by noise, bedding in bands, dark and wet below the high water, a green weed band at the waterline,
// pale salt-crusted lichen above; `attr` mixes in a stone's own tint (the stone op's `own`)
export function rockMaterial({ wetTo = 0.9, own = false } = {}) {
  const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.9 });
  const W = positionWorld;
  const n = n3(W, 1.3).mul(0.5).add(n3(W, 5.7).mul(0.25)).add(n3(W, 23).mul(0.12));
  // sandstone in beds: each bed its own shade, fine laminae inside it, the whole warped a little
  const yb = W.y.add(n3(W, 0.4).mul(0.6)), beds = sin(yb.mul(5.5)).mul(0.5).add(0.5), lam = sin(yb.mul(41)).mul(0.5).add(0.5);
  const bedShade = fract(sin(floor(yb.div(1.15)).mul(91.7)).mul(437.5));
  const tint = own ? attribute('own', 'float') : float(0.5);
  const dry = mix(color(0x6f5f4c), color(0xa48c6c), n.add(0.5).clamp()).mul(mix(float(0.82), float(1.1), beds.mul(0.6).add(bedShade.mul(0.4)))).mul(float(0.94).add(lam.mul(0.08))).mul(float(0.9).add(tint.mul(0.2)));
  const lichen = smoothstep(0.3, 0.7, n3(W, 3.1).add(n3(W, 11).mul(0.4))).mul(smoothstep(wetTo + 0.6, wetTo + 2.0, W.y)).mul(0.25);
  const wet = smoothstep(wetTo + 0.2, wetTo - 0.3, W.y);
  const weed = smoothstep(wetTo + 0.1, wetTo - 0.25, W.y).mul(smoothstep(-1.2, -0.3, W.y)).mul(smoothstep(-0.1, 0.35, n3(W, 2.3).add(n3(W, 9).mul(0.5))));
  m.colorNode = mix(mix(dry, color(0xb8b294), lichen).mul(mix(float(1), float(0.42), wet)), color(0x2f3a1c), weed.mul(0.85));
  m.roughnessNode = mix(float(0.93), float(0.55), wet.mul(smoothstep(-1.5, 0.2, W.y)));
  // relief finer than the mesh: pits, grain and the laminae, as a bump
  m.normalNode = bumpMap(n3(W, 7).mul(0.6).add(n3(W, 29).mul(0.25)).add(lam.mul(0.15)), 1.2);
  return m;
}
// pier timber: weathered grey-brown, dark and weedy below the high water, barnacle-pale specks in the splash zone
export function timberMaterial({ wetTo = 1.4, deck = false } = {}) {
  const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.85 });
  const W = positionWorld;
  const grain = n3(vec3(W.x.mul(9), W.y.mul(deck ? 9 : 0.7), W.z.mul(deck ? 0.7 : 9)), 1).mul(0.5).add(0.5);
  const base = mix(color(deck ? 0x8b7d6b : 0x6e6050), color(deck ? 0xb3a58f : 0x9a8a72), grain).mul(float(0.85).add(n3(W, 0.9).mul(0.2)));
  const wet = smoothstep(wetTo + 0.3, wetTo - 0.2, W.y), weed = smoothstep(wetTo - 0.2, wetTo - 0.7, W.y).mul(smoothstep(-0.2, 0.3, n3(W, 4.0).add(n3(W, 13).mul(0.5))));
  const specks = smoothstep(0.62, 0.7, n3(W, 37)).mul(smoothstep(wetTo + 0.9, wetTo, W.y)).mul(smoothstep(-1.5, -0.2, W.y));
  m.colorNode = mix(mix(base.mul(mix(float(1), float(0.45), wet)), color(0xb5b0a0), specks.mul(0.45)), color(0x2a3318), weed.mul(0.8));
  m.roughnessNode = mix(float(0.88), float(0.35), wet);
  return m;
}
export { THREE };
void max; void clamp;
