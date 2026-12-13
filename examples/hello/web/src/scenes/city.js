// city block: the facade op's buildings from the bake's glTF, shaded by each point's material id (_MAT: wall, frame, glass,
// trim, shop glass, shutter, fascia, roof, ...), each building its own wall colour (_BLD), some windows lit (_WID: one
// number per pane). The street is drawn in TSL.
import * as THREE from 'three/webgpu';
import { Fn, uniform, uniformArray, float, vec3, vec4, int, attribute, positionWorld, hash, mix, step, smoothstep, abs, fract, floor, max, mx_fractal_noise_float, mx_noise_float, bumpMap, select } from 'three/tsl';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { slider } from '../shell.js';
import { loadImpostorAtlas, createImpostors } from 'daedala/nodes/impostor';
import { fetchLoader, towerTint } from './impostor.js';

// per material id: albedo (linear) and roughness; then metalness, how much it glows when lit (windows, shops, the beacon)
const MATS = [
  [0.40, 0.33, 0.26, 0.9, 0, 0], [0.05, 0.05, 0.055, 0.45, 0.3, 0], [0.02, 0.025, 0.03, 0.04, 0, 1], [0.52, 0.5, 0.46, 0.8, 0, 0],
  [0.015, 0.015, 0.015, 0.05, 0, 1.4], [0.28, 0.29, 0.31, 0.45, 0.6, 0], [0.5, 0.1, 0.07, 0.5, 0, 0.25], [0.15, 0.15, 0.15, 0.95, 0, 0],
  [0.4, 0.33, 0.26, 0.9, 0, 0], [0.38, 0.39, 0.41, 0.5, 0.5, 0], [0.11, 0.07, 0.045, 0.7, 0, 0], [0.62, 0.62, 0.6, 0.55, 0.2, 0],
  [0.9, 0.08, 0.05, 0.4, 0, 6], [0.04, 0.04, 0.045, 0.5, 0.6, 0],
];
// wall colours (by building) and shop signs (fascias)
const WALLS = [[0.34, 0.14, 0.085], [0.46, 0.38, 0.27], [0.33, 0.33, 0.32], [0.56, 0.5, 0.41], [0.21, 0.11, 0.075], [0.37, 0.39, 0.41], [0.5, 0.3, 0.18], [0.27, 0.26, 0.23], [0.44, 0.42, 0.37]];
const SIGNS = [[0.55, 0.06, 0.04], [0.03, 0.25, 0.3], [0.6, 0.42, 0.05], [0.05, 0.1, 0.35], [0.12, 0.3, 0.08]];
const v4 = a => new THREE.Vector4(...a);

export async function create({ app, world, meta }) {
  const { scene } = app;
  const M = meta.scenes.city;
  const group = new THREE.Group(); group.visible = false; scene.add(group);
  let block = null;
  const [gltf, atlas] = await Promise.all([new GLTFLoader().loadAsync('data/city/block.glb'), loadImpostorAtlas('data/impostor/tower.json', { loader: fetchLoader })]);
  gltf.scene.traverse(o => { if (o.isMesh && !block) block = o; });

  // ---------------------------------------------------------------- the buildings, by material
  const U = { lit: uniform(0.12), glow: uniform(1) };
  {
    const A = uniformArray(MATS.map(m => v4(m.slice(0, 4))), 'vec4'), B = uniformArray(MATS.map(m => v4([m[4], m[5], 0, 0])), 'vec4');
    const Wc = uniformArray(WALLS.map(c => v4([...c, 0])), 'vec4'), Sc = uniformArray(SIGNS.map(c => v4([...c, 0])), 'vec4');
    const mat = int(attribute('_mat', 'float').add(0.5)), bld = int(attribute('_bld', 'float').add(0.5)), wid = attribute('_wid', 'float');
    const a = A.element(mat), b = B.element(mat);
    const wall = Wc.element(bld.mod(WALLS.length)).xyz, sign = Sc.element(bld.mod(SIGNS.length)).xyz;
    const isWall = mat.equal(0).or(mat.equal(8)), p = positionWorld;
    const grime = mx_fractal_noise_float(vec3(p.x.mul(0.3), p.y.mul(0.08), p.z.mul(0.3)), 3, 2, 0.5).mul(0.18).add(1);
    const albedo = select(isWall, wall.mul(grime).mul(select(mat.equal(8), 0.85, 1)), select(mat.equal(6), sign, a.xyz));
    const m = new THREE.MeshStandardNodeMaterial();
    m.colorNode = albedo;
    m.roughnessNode = a.w; m.metalnessNode = b.x;
    // a pane is lit if its number hashes below the share; warm or cool light, each its own brightness
    const h = hash(wid.mul(9137).add(float(bld).mul(0.37))), h2 = hash(wid.mul(5381).add(3.1));
    const on = step(h, U.lit).mul(step(0.0001, wid));
    const warm = mix(vec3(1.0, 0.62, 0.32), vec3(0.75, 0.82, 1.0), step(0.78, h2)).mul(h2.mul(0.8).add(0.5));
    const shop = vec3(1.0, 0.72, 0.42).mul(select(mat.equal(4), 1, 0));
    m.emissiveNode = select(mat.equal(2), warm.mul(on), select(mat.equal(12), vec3(1, 0.05, 0.02), shop.mul(U.lit.mul(2).min(1)))).mul(b.y).mul(U.glow);
    block.material = m; block.castShadow = block.receiveShadow = true;
    group.add(block);
  }
  // ---------------------------------------------------------------- the street (x 0 to 11, along z), pavements, a plaza
  {
    const m = new THREE.MeshStandardNodeMaterial({ metalness: 0 });
    const p = positionWorld.xz, x = p.x, z = p.y, n = mx_fractal_noise_float(vec3(p.mul(0.8), 1.3), 4, 2.1, 0.55).mul(0.5).add(0.5);
    const road = step(0.15, x).mul(step(x, 11));
    const kerb = max(step(0, x).mul(step(x, 0.15)), step(11, x).mul(step(x, 11.15)));
    // pavement slabs: 1.5 m joints
    const slab = Fn(([q, s]) => { const f = fract(q.div(s)); return step(0.02, f.x).mul(step(f.x, 0.98)).mul(step(0.02, f.y)).mul(step(f.y, 0.98)); });
    const pave = mix(vec3(0.17, 0.165, 0.155), vec3(0.24, 0.23, 0.215), hash(floor(x.div(1.5)).add(floor(z.div(1.5)).mul(57))).mul(0.6).add(n.mul(0.4))).mul(slab(p, 1.5).mul(0.25).add(0.75));
    const asphalt = vec3(0.045, 0.045, 0.048).mul(n.mul(0.5).add(0.75));
    const dash = step(abs(x.sub(5.6)), 0.07).mul(step(fract(z.div(9)), 0.33));
    const edge = max(step(abs(x.sub(0.45)), 0.06), step(abs(x.sub(10.7)), 0.06));
    const lines = max(dash, edge);
    m.colorNode = mix(mix(pave, asphalt, road), vec3(0.6, 0.58, 0.52), lines.mul(road)).mul(select(kerb.greaterThan(0.5), 1.6, 1));
    m.roughnessNode = mix(0.9, 0.75, road);
    m.normalNode = bumpMap(n.mul(0.01).add(mx_noise_float(vec3(p.mul(25), 0)).mul(0.002)).add(kerb.mul(0.04)), 1);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000).rotateX(-Math.PI / 2), m);
    ground.receiveShadow = true; group.add(ground);
  }

  // ---------------------------------------------------------------- the city round it: the impostor scene's tower, far off
  // (a costly thing seen from afar is drawn as an impostor: here 360 towers in one draw, beyond 110 m)
  {
    const towers = createImpostors(atlas, { capacity: 360, tint: towerTint() });
    let k = 0, s = 11;
    const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
    while (k < 360) {
      const r = 110 + rnd() ** 1.6 * 650, a = rnd() * Math.PI * 2, x = -10 + Math.cos(a) * r, z = 30 + Math.sin(a) * r;
      if (x > 0 && x < 16) continue;                                   // not on the avenue
      towers.set(k++, x, 0, z, (0.8 + rnd() * 0.7) * (1 + 0.6 * Math.exp(-r / 250)), Math.floor(rnd() * 4) * Math.PI / 2, 0, 1);
    }
    towers.count = 360; towers.commit();
    towers.mesh.castShadow = false; towers.mesh.receiveShadow = true;
    group.add(towers.mesh);
  }

  let sun = 16;
  const s01 = x => Math.min(1, Math.max(0, x));
  const lightsFor = el => 0.1 + 0.55 * (1 - s01((el + 2) / 14));
  const glowFor = el => 0.15 + 0.85 * (1 - s01((el + 2) / 22)) ** 2;     // lit rooms hardly show in daylight
  U.glow.value = glowFor(sun);
  return {
    group,
    view: { pos: [34, 7.5, 84], target: [-9, 15, 30], fov: 38, near: 0.3, far: 5000, min: 8, max: 400, polar: 0.49 },
    get look() { return { sun: [sun, 112], intensity: 3.2, fog: [70, 1500], shadow: { center: [-12, 0, 32], half: 55, depth: 260 }, exposure: 1.0, env: 0.55, gain: 0.3, clouds: 0.4 }; },
    title: 'city block',
    subtitle: `${M.buildings} buildings from footprints by the <code>facade</code> op: ${M.windows.toLocaleString('en')} windows, ${M.shopfronts} shopfronts, ${M.polygons.toLocaleString('en')} polygons, shaded by the material id on every point.`,
    about: {
      what: 'A street of buildings made from nothing but footprints: closed polygons with a height, a front and a style each.',
      model: 'A <code>generate</code> lays out the lots; a <code>wrangle</code> over prims gives each a height, a front (the street) and settings of its own (balconies, bay windows, ribbon windows, fins, a cornice); <code>facade</code> builds them: storeys, bays, set-back windows, shopfronts, ledges, units, parapets, roof clutter. The far row is built flat (<code>lod: 1</code>).',
      simulation: 'None here: this scene is modelling. Checks: enough buildings, windows and shopfronts; standing on the ground; every material id known.',
      page: 'One glTF from the <code>export</code> op with the material id, building and pane on every point (<code>_mat</code>, <code>_bld</code>, <code>_wid</code>); the material picks colour, roughness and glow by them. Glass reflects the sky. The city round it is the <b>impostors</b> scene\'s tower, drawn far off as impostors.',
      tryit: 'Lower the sun and light the windows. A new street: <code>daedala params set block_seed=12</code>, then <code>daedala bake</code>.',
    },
    controls(box) {
      const litSlider = slider(box, 'lit windows', 0, 1, U.lit.value, v => { U.lit.value = v; }, { format: v => (v * 100).toFixed(0) + '%' });
      slider(box, 'sun height', -6, 60, sun, v => { sun = v; world.setSun(v); U.lit.value = lightsFor(v); U.glow.value = glowFor(v); litSlider.set(U.lit.value); }, { step: 0.5, format: v => v.toFixed(0) + '°' });
    },
    update() {},
  };
}
