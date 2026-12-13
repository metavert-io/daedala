// The sky, the sun and the air every scene shares. The sky is Daedala's (daedala/nodes/sky: the Preetham model three's
// SkyMesh draws, as TSL), with a deck of soft clouds; the haze along every line of sight takes the sky's own colour toward
// the horizon, so far ground melts into it with no band; the environment light (reflections, the sky's fill) is the same
// sky rendered into a cube map. Each scene sets the sun, the haze's reach and the shadow's box with setLook().
import * as THREE from 'three/webgpu';
import { Fn, uniform, float, vec3, normalize, positionWorld, cameraPosition, dot, max, pow, smoothstep, mix, fog, rangeFogFactor, mx_fractal_noise_float } from 'three/tsl';
import { createSkyUniforms, skyRadiance, horizonRadiance, createSkyEnvironment } from 'daedala/nodes/sky';

// the sun's colour after its path through the air: a little Rayleigh and haze extinction by air mass (Kasten and Young)
function sunColor(elDeg) {
  const el = Math.max(elDeg, 0.5), m = 1 / (Math.sin(el * Math.PI / 180) + 0.50572 * Math.pow(el + 6.07995, -1.6364));
  const tau = [0.032, 0.062, 0.13];
  return new THREE.Color(...tau.map(t => Math.exp(-t * m)));
}

export function createWorld(app) {
  const { scene, renderer } = app;
  const U = createSkyUniforms({ turbidity: 4.5, rayleigh: 1.6, mieCoefficient: 0.005, mieDirectionalG: 0.82 });
  const S = { gain: uniform(0.3), cloud: uniform(0.42), sunTint: uniform(new THREE.Color(1, 0.9, 0.75)) };

  // ---------------------------------------------------------------- the dome: sky, sun disc, clouds
  const dome = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 32), new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false }));
  dome.material.colorNode = Fn(() => {
    const d = normalize(positionWorld.sub(cameraPosition)), s = normalize(U.sunDir);
    // (the glow round a low sun held to a few times the rest of the sky's brightness: bloom would spread it over the frame)
    const raw = skyRadiance(d, U).mul(S.gain), rl = dot(raw, vec3(0.2126, 0.7152, 0.0722));
    const sky = raw.div(max(rl.div(S.gain.mul(5)), 1)).toVar();
    const sd = max(dot(d, s), 0);
    sky.addAssign(S.sunTint.mul(smoothstep(0.99985, 0.99995, sd).mul(20)));                 // the disc
    // clouds: a deck on a plane overhead, big soft shapes, lit warm toward the sun and grey away from it
    const p = d.xz.div(d.y.add(0.08)).mul(0.55);
    const c = mx_fractal_noise_float(vec3(p.x.add(4.1), p.y.mul(1.6), 2.7), 5, 2.1, 0.5).mul(0.5).add(0.5);
    const cover = smoothstep(float(0.9).sub(S.cloud.mul(0.5)), 1.0, c).mul(smoothstep(0.02, 0.2, d.y));
    const lit = mix(vec3(0.62, 0.64, 0.7), S.sunTint.mul(1.25), pow(sd, 3).mul(0.6).add(0.4));
    const base = horizonRadiance(d, U).mul(S.gain).mul(1.1);
    sky.assign(mix(sky, base.mul(lit).mul(1.6).add(lit.mul(0.05)), cover.mul(0.85)));
    // below the horizon: the haze's colour (the far ground meets it)
    return mix(sky, horizonRadiance(d, U).mul(S.gain), smoothstep(0.0, -0.04, d.y));
  })();
  dome.frustumCulled = false; dome.renderOrder = -10;
  scene.add(dome);

  // ---------------------------------------------------------------- haze: the sky's colour along the line of sight
  const fogNear = uniform(60), fogFar = uniform(900);
  // (its glow toward a low sun held to a few times the haze elsewhere, or looking into the sun washes everything out)
  const haze = horizonRadiance(normalize(positionWorld.sub(cameraPosition)), U).mul(S.gain), lum = dot(haze, vec3(0.2126, 0.7152, 0.0722));
  scene.fogNode = fog(haze.div(max(lum.div(S.gain.mul(1.6)), 1)), rangeFogFactor(fogNear, fogFar));

  // ---------------------------------------------------------------- light: the sun, the sky as an environment
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  const sun = new THREE.DirectionalLight(0xffffff, 3);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  sun.shadow.bias = -0.0003; sun.shadow.normalBias = 0.03;
  scene.add(sun, sun.target);
  const env = createSkyEnvironment(renderer, U, { size: 128, ground: new THREE.Color(0.12, 0.13, 0.08) });
  const look = { el: 20, az: 40, intensity: 3, shadow: { center: [0, 0, 0], half: 20, depth: 120 } };

  function setSun(el, az = look.az) {
    look.el = el; look.az = az;
    const e = el * Math.PI / 180, a = az * Math.PI / 180, dir = new THREE.Vector3(Math.cos(e) * Math.sin(a), Math.sin(e), Math.cos(e) * Math.cos(a));
    U.sunDir.value.copy(dir);
    const col = sunColor(el);
    sun.color.copy(col);
    sun.intensity = look.intensity * smoothstep1(-1, 6, el);
    S.sunTint.value.copy(col);
    const c = new THREE.Vector3(...look.shadow.center);
    sun.target.position.copy(c);
    sun.position.copy(c).addScaledVector(dir, look.shadow.depth * 0.5);
    env.update();
    scene.environment = env.texture;
  }
  const smoothstep1 = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

  // setLook({ sun: [elevation, azimuth] (degrees; azimuth from +z toward +x), intensity, fog: [near, far], shadow: { center,
  //   half (half the box's width, m), depth }, exposure, env (the environment's strength against the sky's), gain (the sky's
//   brightness: Preetham's units against the sun's), clouds })
  function setLook(o) {
    if (o.intensity !== undefined) look.intensity = o.intensity;
    if (o.shadow) {
      look.shadow = { ...look.shadow, ...o.shadow };
      const h = look.shadow.half, cam = sun.shadow.camera;
      Object.assign(cam, { left: -h, right: h, top: h, bottom: -h, near: 0.5, far: look.shadow.depth });
      cam.updateProjectionMatrix();
      sun.shadow.normalBias = o.shadow.normalBias ?? 0.03 * h / 20;
    }
    if (o.fog) { fogNear.value = o.fog[0]; fogFar.value = o.fog[1]; }
    if (o.exposure !== undefined) renderer.toneMappingExposure = o.exposure;
    if (o.gain !== undefined) S.gain.value = o.gain;
    if (o.env !== undefined) look.env = o.env;
    scene.environmentIntensity = (look.env ?? 1) * S.gain.value;   // the environment is the sky, as bright as the dome
    if (o.clouds !== undefined) S.cloud.value = o.clouds;
    if (o.sun) setSun(o.sun[0], o.sun[1]);
  }
  // each frame: the dome round the camera, just inside its far plane
  function update(camera) { dome.position.copy(camera.position); dome.scale.setScalar(camera.far * 0.9); }
  return { U, sun, env, dome, setLook, setSun, update, look, uniforms: S, sunDirection: U.sunDir };
}
