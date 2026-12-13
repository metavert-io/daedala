// impostors: one tower, baked by the impostor op into atlases of 144 views, drawn a few hundred times as camera-facing quads
// in one draw call (daedala/nodes/impostor: loadImpostorAtlas + createImpostors). Each quad marches its line of sight
// through the nearest views' depth, so the towers keep their shape as you fly round them, and the baked normals light them
// with the scene's sun.
import * as THREE from 'three/webgpu';
import { vec3, attribute, positionWorld, hash, mix, step, fract, floor, abs, max, min, smoothstep, mx_fractal_noise_float, bumpMap } from 'three/tsl';
import { loadImpostorAtlas, createImpostors } from 'daedala/nodes/impostor';
import { slider, toggle } from '../shell.js';

const PITCH = 40, LOT = 18;          // a block every 40 m: four lots of 18 m round its middle, streets between
// images fetched (so the loading bar counts them), decoded as they are: the atlases are already premultiplied by coverage
export const fetchLoader = { async loadAsync(url) { const blob = await (await fetch(url)).blob(); return new THREE.Texture(await createImageBitmap(blob, { imageOrientation: 'none', premultiplyAlpha: 'none', colorSpaceConversion: 'none' })); } };

// each tower its own wall colour: a tint from its place (the instance's origin), warm brick to cool concrete
export function towerTint() {
  const at = attribute('iImpA', 'vec4'), h = hash(at.x.mul(0.137).add(at.z.mul(0.071))), h2 = hash(at.z.mul(0.113).sub(at.x.mul(0.059)));
  return mix(vec3(1.25, 0.82, 0.62), vec3(0.78, 0.88, 1.02), h).mul(h2.mul(0.45).add(0.75));
}

export async function create({ app, meta }) {
  const { scene } = app;
  const M = meta.scenes.impostor;
  const group = new THREE.Group(); group.visible = false; scene.add(group);
  const atlas = await loadImpostorAtlas('data/impostor/tower.json', { loader: fetchLoader });

  // ---------------------------------------------------------------- the towers: lots sorted outward from the middle
  const CAP = 1600, towers = createImpostors(atlas, { capacity: CAP, tint: towerTint() });
  towers.mesh.castShadow = true; towers.mesh.receiveShadow = true;
  group.add(towers.mesh);
  const lots = [];
  for (let bx = -14; bx <= 14; bx++) for (let bz = -14; bz <= 14; bz++) for (const [ox, oz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    const x = bx * PITCH + ox * (LOT / 2 + 0.5), z = bz * PITCH + oz * (LOT / 2 + 0.5), r = Math.hypot(x, z);
    const k = lots.length, rnd = s => { const v = Math.sin(k * 12.9898 + s * 78.233) * 43758.5453; return v - Math.floor(v); };
    // taller toward the middle; turned a quarter at a time (fronts on the street), never quite the same twice
    const scale = (0.75 + rnd(1) * 0.45) * (1 + 0.55 * Math.exp(-r * r / (2 * 160 * 160)));
    lots.push({ x, z, r: r + rnd(2) * 25, scale, turn: Math.floor(rnd(3) * 4) * Math.PI / 2 + (rnd(4) - 0.5) * 0.06 });
  }
  lots.sort((a, b) => a.r - b.r);
  let count = 0;
  function setCount(n) {
    count = Math.min(n, CAP, lots.length);
    for (let k = 0; k < count; k++) { const l = lots[k]; towers.set(k, l.x, 0, l.z, l.scale, l.turn, 0, 1); }
    towers.count = count; towers.commit();
  }
  setCount(500);

  // ---------------------------------------------------------------- the ground: streets and the pavements round the lots
  {
    const m = new THREE.MeshStandardNodeMaterial({ metalness: 0 });
    const p = positionWorld.xz, c = fract(p.div(PITCH)).sub(0.5).mul(PITCH), n = mx_fractal_noise_float(vec3(p.mul(0.25), 2.2), 4, 2, 0.5).mul(0.5).add(0.5);
    const inBlock = step(max(abs(c.x), abs(c.y)), LOT + 1.5);
    const pave = vec3(0.2, 0.195, 0.185).mul(n.mul(0.3).add(0.85)), asphalt = vec3(0.05, 0.05, 0.053).mul(n.mul(0.5).add(0.75));
    const line = step(abs(abs(c.x).sub(PITCH / 2)), 0.1).add(step(abs(abs(c.y).sub(PITCH / 2)), 0.1)).min(1).mul(step(fract(p.x.add(p.y).div(6)), 0.5)).mul(0.6);
    m.colorNode = mix(mix(asphalt, vec3(0.5, 0.48, 0.42), line), pave, inBlock);
    m.roughnessNode = mix(0.8, 0.92, inBlock);
    m.normalNode = bumpMap(n.mul(0.02), 1);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(8000, 8000).rotateX(-Math.PI / 2), m);
    ground.receiveShadow = true; group.add(ground);
  }

  // ---------------------------------------------------------------- the atlas, shown on request
  const peek = document.createElement('figure');
  peek.className = 'dx'; peek.id = 'hx-atlas';
  peek.innerHTML = `<img alt="The tower's colour atlas: 12 by 12 views of it" src="data/impostor/tower.color.png"><figcaption>The colour atlas: ${M.frames} × ${M.frames} views, ${M.W} × ${M.H} texels (normal and depth atlases beside it)</figcaption>`;
  peek.style.cssText = 'position:fixed;left:24px;bottom:140px;z-index:25;margin:0;padding:10px;border-radius:12px;background:#0b0d13e0;border:1px solid #ffffff1f;display:none;max-width:260px;font-size:11px;line-height:1.4;opacity:.95';
  peek.querySelector('img').style.cssText = 'display:block;height:min(52vh,560px);width:auto;max-width:100%;background:repeating-conic-gradient(#ffffff10 0 25%,#0000 0 50%) 0 0/16px 16px;border-radius:6px;margin-bottom:6px';
  document.body.appendChild(peek);
  document.head.appendChild(Object.assign(document.createElement('style'), { textContent: '.dx-shot #hx-atlas{display:none!important}' }));
  let showAtlas = false;
  const syncPeek = () => { peek.style.display = showAtlas && group.visible ? 'block' : 'none'; };

  return {
    group,
    view: { pos: [330, 55, 240], target: [0, 35, 0], fov: 36, near: 1, far: 9000, min: 40, max: 1400, polar: 0.47 },
    look: { sun: [18, 100], intensity: 3.2, fog: [200, 2800], shadow: { center: [0, 0, 0], half: 420, depth: 1200, normalBias: 0.6 }, exposure: 1.0, env: 0.5, gain: 0.3, clouds: 0.4 },
    title: 'impostors',
    subtitle: `One tower from the <code>facade</code> op, photographed by the <code>impostor</code> op from ${M.frames * M.frames} directions, drawn here as ${count} camera-facing quads in a single draw call.`,
    about: {
      what: 'A city of towers that costs about as much to draw as a few hundred squares: each tower is one quad showing the baked view nearest the camera.',
      model: 'A footprint (<code>generate</code>) with a height and a front (<code>wrangle</code> over prims), built by <code>facade</code> and painted by material (<code>wrangle</code>).',
      simulation: `The <code>impostor</code> op renders it headless on the GPU from ${M.frames} × ${M.frames} directions over the upper hemisphere (<code>across: 'tall'</code>: frames as wide as the tower, not its bounding sphere) into colour, normal and depth atlases; <code>writeImpostor</code> saves them as PNGs.`,
      page: '<code>loadImpostorAtlas</code> and <code>createImpostors</code> from <code>daedala/nodes/impostor</code>: one instanced quad per tower, each turned and scaled; the shader blends the four nearest views, marched through their depth, and lights them with the baked normals.',
      tryit: 'Drag the <b>towers</b> slider; fly in close (within about five tower widths their flatness shows). <b>show the atlas</b> shows what the GPU reads.',
    },
    controls(box) {
      slider(box, 'towers', 20, CAP, count, v => { setCount(Math.round(v)); }, { step: 10, format: v => String(Math.round(v)) });
      toggle(box, 'show the atlas', showAtlas, on => { showAtlas = on; syncPeek(); });
      syncPeek();
    },
    hide() { peek.style.display = 'none'; },
    update() {},
  };
}
