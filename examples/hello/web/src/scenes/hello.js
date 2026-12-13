// hello: the ground, rocks and vine as the bake exported them (glTF, with each point's colour), lit by a low sun; the pond's
// ripple is the scene's kernel formula run live in TSL with the time in it, plus rings where you click the water.
import * as THREE from 'three/webgpu';
import {
  Fn, uniform, uniformArray, float, vec2, vec3, attribute, positionWorld, positionLocal, length, sin, exp, max, min, abs, mix, smoothstep,
  normalize, mx_fractal_noise_float, mx_noise_float, bumpMap, transformNormalToView, select, int,
} from 'three/tsl';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { slider, toggle } from '../shell.js';
import { createGrass } from './grass.js';
import { createMeadow, grassAt, fine } from './meadow.js';

const HALF = 12;                                   // the scene's ground is 24 m square, its border eased to y = 0
const loadMesh = async url => { let m = null; (await new GLTFLoader().loadAsync(url)).scene.traverse(o => { if (o.isMesh && !m) m = o; }); return m; };

export async function create({ app, world, meta }) {
  const { scene, camera, renderer } = app;
  const M = meta.scenes.hello, P = M.pond, R = M.ripple;
  const group = new THREE.Group(); group.visible = false; scene.add(group);
  const [ground, rocks, vine, pond] = await Promise.all(['ground', 'rocks', 'vine', 'pond'].map(k => loadMesh(`data/hello/${k}.glb`)));

  // ---------------------------------------------------------------- the ground: the scene's colours (Cd), grass up close
  {
    const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.95, metalness: 0 });
    const p = positionWorld.xz, f = fine(p), edge = smoothstep(HALF - 3.5, HALF - 0.2, max(abs(p.x), abs(p.y)));
    const cd = mix(attribute('color', 'vec3'), grassAt(p), edge);
    m.colorNode = cd.mul(f.mul(0.45).add(0.78));
    m.normalNode = bumpMap(f.mul(0.04).add(mx_noise_float(vec3(p.mul(40), 0)).mul(0.006)), 1);
    ground.material = m; ground.receiveShadow = true; ground.castShadow = true;
  }
  // the meadow beyond, rising into low hills far off (cut away under the scene's own ground)
  group.add(createMeadow({ hole: HALF }));
  // ---------------------------------------------------------------- rocks and the vine: their colours, a little grain
  {
    const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.86, metalness: 0 });
    const p = positionWorld, n = mx_fractal_noise_float(p.mul(6), 4, 2.1, 0.55);
    m.colorNode = attribute('color', 'vec3').mul(n.mul(0.25).add(1));
    m.normalNode = bumpMap(n.mul(0.012).add(mx_noise_float(p.mul(30)).mul(0.002)), 1);
    rocks.material = m; rocks.castShadow = rocks.receiveShadow = true;
    vine.material = new THREE.MeshStandardNodeMaterial({ roughness: 0.62, metalness: 0 });
    vine.material.colorNode = attribute('color', 'vec3').mul(1.1);
    vine.castShadow = vine.receiveShadow = true;
  }
  // ---------------------------------------------------------------- the pond
  // The kernel's formula (scenes/hello.ts: level + amplitude sin(k r) / (r + 1)) with the time in it, so the rings move
  // out at `speed` m/s; and up to eight rings of your own: a packet of waves that runs out from where you clicked and fades.
  const U = { amp: uniform(R.amplitude), k: uniform(R.k), speed: uniform(0.35), t: uniform(0), drops: uniformArray(Array.from({ length: 8 }, () => new THREE.Vector4(0, 0, -100, 0)), 'vec4') };
  const C = vec2(P.x, P.z);
  const height = Fn(([q]) => {
    const r = length(q.sub(C));
    const h = sin(r.mul(U.k).sub(U.t.mul(U.k).mul(U.speed))).mul(U.amp).div(r.add(1)).toVar();
    for (let i = 0; i < 8; i++) {
      const d = U.drops.element(int(i)), age = U.t.sub(d.z), ri = length(q.sub(d.xy)), front = age.mul(0.55);
      const env = exp(ri.sub(front).div(0.32).pow(2).negate()).mul(exp(age.mul(-0.45))).div(ri.mul(1.5).add(1));
      h.addAssign(select(age.greaterThan(0), sin(ri.sub(front).mul(U.k).mul(1.6)).mul(env).mul(d.w), float(0)));
    }
    return h;
  });
  {
    const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.04, metalness: 0 });
    m.positionNode = vec3(positionLocal.x, float(P.level).add(height(positionLocal.xz)), positionLocal.z);
    const q = positionWorld.xz, e = 0.01, h0 = height(q);
    m.normalNode = transformNormalToView(normalize(vec3(h0.sub(height(q.add(vec2(e, 0)))), e, h0.sub(height(q.add(vec2(0, e)))))));
    // what shows through: the dug bowl's mud where it is shallow, dark water where it is deep (the bowl's depth is the
    // scene's formula too)
    const r = length(q.sub(C)), bed = float(P.level + 0.04).sub(float(P.depth + 0.04).mul(float(1).sub(min(r.div(P.radius), 1).pow(2))));
    const depth = max(float(P.level).sub(bed), 0);
    m.colorNode = mix(vec3(0.09, 0.075, 0.05), vec3(0.008, 0.02, 0.022), float(1).sub(exp(depth.mul(-9))));
    pond.material = m; pond.receiveShadow = true;
  }
  group.add(ground, rocks, vine, pond);
  const grass = createGrass({ ground, rocks, vine, half: HALF, pond: P, time: U.t, sun: world.U.sunDir, sunColor: world.uniforms.sunTint });
  group.add(grass.mesh);

  // click the water to drop a stone in it
  const ray = new THREE.Raycaster(), plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -P.level), hit = new THREE.Vector3();
  let next = 0, down = null;
  const onDown = e => { down = [e.clientX, e.clientY]; };
  const onUp = e => {
    if (!group.visible || !down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return;
    ray.setFromCamera(new THREE.Vector2(e.clientX / innerWidth * 2 - 1, -(e.clientY / innerHeight) * 2 + 1), camera);
    if (!ray.ray.intersectPlane(plane, hit) || Math.hypot(hit.x - P.x, hit.z - P.z) > P.radius * 0.95) return;
    U.drops.array[next].set(hit.x, hit.z, U.t.value, 0.05); next = (next + 1) % 8;
  };
  renderer.domElement.addEventListener('pointerdown', onDown);
  renderer.domElement.addEventListener('pointerup', onUp);

  let sun = 8;
  return {
    group,
    view: { pos: [9.6, 1.9, 8.2], target: [2.2, -0.2, -3.0], fov: 40, near: 0.05, far: 3000, min: 2, max: 40, polar: 0.49 },
    get look() { return { sun: [sun, 165], intensity: 3.4, fog: [70, 2200], shadow: { center: [0, 0, 0], half: 17, depth: 90 }, exposure: 1.05, env: 0.8, gain: 0.3, clouds: 0.45 }; },
    title: 'hello',
    subtitle: `Hills with a pond dug into them, ${M.rocks} boulders and a vine laid over whatever is under it, all from <code>scenes/hello.ts</code>; the ripple is the scene's GPU kernel, run live.`,
    about: {
      what: 'The first scene: hills, a pond, boulders and a vine, cooked by Daedala into glTF files the page loads, and a ripple computed on the GPU. Pick the other scenes above; <b>&lt;/&gt;</b> shows the code that made each one.',
      model: '<code>grid</code> + <code>noise</code> for the hills; a <code>wrangle</code> digs the pond and colours the ground; <code>sphere</code> → <code>scatter</code> (weighted) → <code>copytopoints</code> → a lumpy <code>wrangle</code> for the boulders; a <code>line</code> <code>resample</code>d, draped by a <code>wrangle</code> casting rays down, then <code>sweep</code> and leaves by <code>copytopoints</code>.',
      simulation: 'The ripple is a <code>kernel</code>: TSL run per point on the GPU. Checks: the pond holds as much water as a paraboloid that deep, the boulders are closed meshes.',
      page: 'The <code>export</code> op\'s glTF files with their colours; the kernel\'s formula with the time in it; grass blades stood on the scene\'s ground (its heights and colours), the haze and the sky (<code>daedala/nodes/sky</code>) in TSL.',
      tryit: 'Click the pond to drop a stone in it. Drag to look round. Change the scene: <code>daedala params set rocks=150 hills=2.2</code>, then <code>daedala bake</code>.',
    },
    controls(box) {
      slider(box, 'ripple height', 0, 0.16, U.amp.value, v => { U.amp.value = v; }, { format: v => (v * 100).toFixed(0) + ' cm' });
      slider(box, 'ring spacing', 0.6, 3, 2 * Math.PI / U.k.value, v => { U.k.value = 2 * Math.PI / v; }, { format: v => v.toFixed(2) + ' m' });
      slider(box, 'sun height', 2, 60, sun, v => { sun = v; world.setSun(v); }, { step: 0.5, format: v => v.toFixed(0) + '°' });
      slider(box, 'wind in the grass', 0, 2.5, grass.wind.value, v => { grass.wind.value = v; }, { format: v => '× ' + v.toFixed(2) });
      toggle(box, `the page's grass (${(grass.count / 1000).toFixed(0)}k blades)`, grass.mesh.visible, on => { grass.mesh.visible = on; });
    },
    update(c) { U.t.value = c.t; },
  };
}
