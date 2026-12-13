// baked animation: a row of banners in the wind and stone blocks that break where they land, every one played on the GPU
// from the vertex animation textures the vat op baked (daedala/nodes/vat: loadVat + createVatInstances). No simulation
// runs here: each vertex reads where it is at its own instance's time.
import * as THREE from 'three/webgpu';
import { uniform, float, vec2, vec3, attribute, positionWorld, uv, hash, mix, step, smoothstep, abs, fract, floor, max, min, faceDirection, instanceIndex, select, mx_fractal_noise_float, mx_noise_float, bumpMap } from 'three/tsl';
import { loadVat, createVatInstances } from 'daedala/nodes/vat';
import { slider, toggle, buttons } from '../shell.js';
import { createMeadow } from './meadow.js';

const BANNERS = 9, BLOCKS = 3, PERIOD = 6.5;          // blocks: one every PERIOD / BLOCKS seconds, each breaking again every PERIOD
const COLORS = [[0.36, 0.025, 0.03], [0.02, 0.06, 0.2], [0.03, 0.16, 0.08], [0.2, 0.04, 0.16]];

export async function create({ app, meta }) {
  const { scene } = app;
  const M = meta.scenes.vat;
  const group = new THREE.Group(); group.visible = false; scene.add(group);
  const [banner, debris] = await Promise.all([loadVat('data/vat/banner.json'), loadVat('data/vat/debris.json')]);
  const time = uniform(0);

  // ---------------------------------------------------------------- the banners: one draw, each at its own time and speed
  const flags = [];
  {
    // (cloth is matt: little of the bright sky's reflection at grazing angles)
    const m = new THREE.MeshPhysicalNodeMaterial({ side: THREE.DoubleSide, roughness: 0.9, metalness: 0, specularIntensity: 0.2 });
    const t = uv(), k = float(instanceIndex).mod(COLORS.length);
    const c0 = select(k.lessThan(1), vec3(...COLORS[0]), select(k.lessThan(2), vec3(...COLORS[1]), select(k.lessThan(3), vec3(...COLORS[2]), vec3(...COLORS[3]))));
    // a gold border and a ring with a disc in it (measured in metres on the 1.2 x 2 m cloth), a woven grain
    const border = step(t.x, 0.06).add(step(0.94, t.x)).add(step(t.y, 0.04)).add(step(abs(t.y.sub(0.1)), 0.012)).min(1);
    const d = vec2(t.x.sub(0.5).mul(1.2), t.y.sub(0.58).mul(2)).length();
    const emblem = step(abs(d.sub(0.3)), 0.03).add(step(d, 0.17)).min(1);
    const weave = mx_noise_float(vec3(t.x.mul(160), t.y.mul(260), 0)).mul(0.1).add(1);
    m.colorNode = mix(c0, vec3(0.62, 0.45, 0.14), max(border, emblem)).mul(weave);
    const inst = createVatInstances(banner, m, { capacity: BANNERS, time });
    m.normalNode = m.normalNode.mul(faceDirection);                  // cloth seen from either side
    inst.mesh.castShadow = inst.mesh.receiveShadow = true;
    for (let k = 0; k < BANNERS; k++) {
      const x = (k - (BANNERS - 1) / 2) * 2.6;
      flags.push({ x, offset: k * 1.37 % 4, speed: 0.85 + (k * 0.618 % 1) * 0.3 });
    }
    flags.inst = inst; group.add(inst.mesh);
    // poles and bars (the banners hang from y = 4, 1.2 m wide)
    const pole = new THREE.CylinderGeometry(0.035, 0.045, 4.4, 10).translate(0, 2.2, 0);
    const bar = new THREE.CylinderGeometry(0.025, 0.025, 1.5, 8).rotateZ(Math.PI / 2).translate(0, 4.0, 0);
    const pm = new THREE.MeshStandardMaterial({ color: 0x1a1a1c, roughness: 0.4, metalness: 0.7 });
    const poles = new THREE.InstancedMesh(pole, pm, BANNERS * 2), bars = new THREE.InstancedMesh(bar, pm, BANNERS);
    const mtx = new THREE.Matrix4();
    flags.forEach((f, k) => { poles.setMatrixAt(k * 2, mtx.makeTranslation(f.x - 0.68, 0, -0.02)); poles.setMatrixAt(k * 2 + 1, mtx.makeTranslation(f.x + 0.68, 0, -0.02)); bars.setMatrixAt(k, mtx.makeTranslation(f.x, 0, 0)); });
    for (const o of [poles, bars]) { o.castShadow = o.receiveShadow = true; group.add(o); }
  }
  const U = { wind: 1, slow: false };
  function placeFlags() { flags.forEach((f, k) => flags.inst.set(k, f.x, 0, 0, 1, 0, f.offset, f.speed * U.wind)); flags.inst.count = BANNERS; flags.inst.commit(); }
  placeFlags();

  // ---------------------------------------------------------------- the blocks: the same baked break, three times over
  const blocks = [];
  {
    const m = new THREE.MeshPhysicalNodeMaterial({ roughness: 0.96, metalness: 0, specularIntensity: 0.4 });
    const piece = attribute('vatPiece', 'float'), p = positionWorld;
    const tone = hash(piece.mul(7.31)).mul(0.12).add(0.9), grain = mx_fractal_noise_float(p.mul(9), 3, 2, 0.5);
    m.colorNode = vec3(0.31, 0.27, 0.22).mul(tone).mul(grain.mul(0.18).add(1));
    const inst = createVatInstances(debris, m, { capacity: BLOCKS, time });
    inst.mesh.castShadow = inst.mesh.receiveShadow = true;
    group.add(inst.mesh);
    for (let k = 0; k < BLOCKS; k++) blocks.push({ x: (k - 1) * 5.2, z: 5.5 + (k % 2) * 1.2, yaw: [0.4, 2.1, 3.9][k], phase: k * PERIOD / BLOCKS, start: null });
    blocks.inst = inst;
  }
  // Each block plays from its start (offset = -start * speed: the texture's time is time * speed + offset) and holds its
  // last frame (the bake's loop is 'clamp': the pieces lie where they settled); every PERIOD it breaks again.
  let base = 0;
  function placeBlocks(t, force = false) {
    const speed = U.slow ? 0.25 : 1, P = PERIOD / speed;
    let changed = force;
    for (const [k, b] of blocks.entries()) {
      const ph = b.phase / speed, start = base + ph + Math.floor((t - base - ph) / P) * P;
      if (start !== b.start) { b.start = start; changed = true; }
      blocks.inst.set(k, b.x, 0, b.z, 1, b.yaw, -start * speed, speed);
    }
    if (changed) { blocks.inst.count = BLOCKS; blocks.inst.commit(); }
  }

  // ---------------------------------------------------------------- a paved yard on a meadow
  {
    const m = new THREE.MeshStandardNodeMaterial({ metalness: 0 });
    const p = positionWorld.xz, row = floor(p.y.div(0.45)), q = vec2(p.x.div(0.9).add(row.mul(0.5)), p.y.div(0.45));
    const f = fract(q), id = floor(q), joint = step(0.04, f.x).mul(step(f.x, 0.96)).mul(step(0.07, f.y)).mul(step(f.y, 0.93));
    const n = mx_fractal_noise_float(vec3(p.mul(1.2), 0.7), 4, 2.1, 0.5).mul(0.5).add(0.5);
    const stone = mix(vec3(0.25, 0.2, 0.15), vec3(0.34, 0.29, 0.22), hash(id.x.add(id.y.mul(131)))).mul(n.mul(0.3).add(0.82));
    m.colorNode = mix(vec3(0.07, 0.065, 0.05), stone, joint);
    m.roughnessNode = float(0.9);
    m.normalNode = bumpMap(joint.mul(0.01).add(n.mul(0.008)), 1);
    const yard = new THREE.Mesh(new THREE.PlaneGeometry(36, 26).rotateX(-Math.PI / 2).translate(0, 0, 2), m);
    yard.receiveShadow = true; group.add(yard, createMeadow({ flat: 24 }));
  }

  let now = 0;
  return {
    group,
    view: { pos: [13.5, 2.2, 13.5], target: [-1.5, 1.7, 1.5], fov: 40, near: 0.05, far: 3000, min: 2, max: 80, polar: 0.49 },
    look: { sun: [28, 35], intensity: 3.3, fog: [60, 1800], shadow: { center: [0, 0, 2.5], half: 16, depth: 80 }, exposure: 0.95, env: 0.5, gain: 0.3, clouds: 0.5 },
    title: 'baked animation',
    subtitle: `Cloth and breaking stone simulated once by Daedala, baked into vertex animation textures (${(M.bytes / 1e3).toFixed(0)} kB), and played back here on the GPU: ${BANNERS} banners and ${BLOCKS} blocks, each at its own time.`,
    about: {
      what: 'Simulations played back instead of run: the page only reads, per vertex, where each point (or piece) was at that moment.',
      model: 'A <code>grid</code> stood upright and pinned along its top (<code>transform</code>, <code>wrangle</code>); a <code>box</code> cut into 24 pieces by <code>fracture</code> and glued together.',
      simulation: `<code>cloth</code> in a gusty wind for 4 s; <code>rigid</code> (Rapier) throws the block down, where the glue breaks (${M.debris.broken} pieces broke free) and the pieces settle. The <code>vat</code> op bakes each: the cloth as every point\'s offset and normal per frame (<code>soft</code>), the stone as every piece\'s pivot and rotation (<code>rigid</code>), and checks the playback against the simulation.`,
      page: '<code>loadVat</code> and <code>createVatInstances</code> from <code>daedala/nodes/vat</code>: one draw for all the banners and one for all the blocks; each instance has a place, a turn, a start and a speed.',
      tryit: 'Change the <b>wind</b>, play the stone in <b>slow motion</b>, or <b>break them again</b>. A gale: <code>daedala params set wind=9</code>, then <code>daedala bake</code>.',
    },
    controls(box) {
      slider(box, 'wind', 0.3, 2, U.wind, v => { U.wind = v; placeFlags(); }, { format: v => '× ' + v.toFixed(2) });
      toggle(box, 'slow motion', U.slow, on => { U.slow = on; placeBlocks(now, true); });
      buttons(box, [['break them again', () => { base = now; blocks.forEach((b, k) => { b.phase = k * 0.45; }); placeBlocks(now, true); }]]);
    },
    update(c) { now = c.t; time.value = c.t; placeBlocks(c.t); },
  };
}
