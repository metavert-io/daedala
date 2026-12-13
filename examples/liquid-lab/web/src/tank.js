// The tank's three scenes, solved live: the dam break (a column released by a gate, round a concrete block), jets (two
// nozzles into a shallow pool, an overflow at the back wall holding its level) and floating crates (Rapier bodies pushed by
// the water's own pressure). Or the dam break's baked run, played from its cache.
import * as THREE from 'three/webgpu';
import { Fn, If, instanceIndex } from 'three/tsl';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createLiquid } from 'daedala/solvers/liquid';
import { createWhitewater } from 'daedala/solvers/liquid-whitewater';
import { createSdf } from 'daedala/solvers/sdf';
import { loadBin, loadJSON, slider, buttons } from './shell.js';
import { drawWater, loadBaked } from './water.js';
import * as look from './look.js';

export async function loadGlb(url) {
  const buf = await loadBin(url, Uint8Array);
  return new Promise((res, rej) => new GLTFLoader().parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '', res, rej));
}
// a signed-distance volume the bake wrote (int16 millimetres) as the solver's obstacle
export async function loadSdf(meta, key) {
  const s = meta.sdf[key], q = await loadBin(`data/${s.file}`, Int16Array), data = new Float32Array(q.length);
  for (let i = 0; i < q.length; i++) data[i] = q[i] * s.scale;
  return createSdf({ data, dims: s.dims, origin: s.origin, dx: s.dx });
}
// the glTF's materials (named by the bake) swapped for the page's own
export function dress(root, mats, { shadows = true, glassOrder = 20 } = {}) {
  root.traverse(o => {
    if (!o.isMesh) return;
    const n = o.material?.name ?? '';
    o.material = mats[n] ?? mats.default;
    o.castShadow = o.receiveShadow = shadows && n !== 'glass';
    if (n === 'glass') o.renderOrder = glassOrder;
  });
  return root;
}

// the tank's water: clear, a little green, its foam not too bright
const WATER = { absorption: [0.7, 0.16, 0.1], color: [0.02, 0.075, 0.07], foamBright: 0.08, refraction: 0.05 };

export async function runTank(app, { scene: name, view, mode, meta, q, panel, restartWith, restartSlider }) {
  const { scene, renderer } = app;
  const L = meta.layout, T = L.tank, [LX, LY, LZ] = T.size;
  look.skyAndSun(app, { sun: [q.has('sunaz') ? +q.get('sunaz') : 28, q.has('sunel') ? +q.get('sunel') : 24], shadow: { r: 4.5, at: [1.5, 0.3, 0.75] }, clouds: 0.3, fogFrom: 40, fogTo: 400, sunIntensity: 3.2 });
  // the yard round the tank
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400).rotateX(-Math.PI / 2), look.pavingMaterial());
  ground.position.y = -0.41; ground.receiveShadow = true; scene.add(ground);

  // ---- the tank, from the bake's glTF
  const glb = await loadGlb('data/tank.glb');
  const mats = {
    tiles: look.tilesMaterial(), concrete: look.concreteMaterial(), steel: look.steelMaterial(0x9aa3a8, 0.38, 0.75), glass: look.glassMaterial(),
    brass: look.steelMaterial(0xc9a15a, 0.3, 1), wood: look.woodMaterial(), paint: look.woodMaterial(0xa8452e), default: look.concreteMaterial(),
  };
  dress(glb.scene, mats); scene.add(glb.scene);
  const part = n => glb.scene.getObjectByName(n);
  const only = { gate: name === 'dam', guides: name === 'dam', nozzle0: name === 'jet', nozzle1: name === 'jet', crate0: name === 'float', crate1: name === 'float', crate2: name === 'float' };
  for (const [n, on] of Object.entries(only)) { const o = part(n); if (o) o.visible = on; }
  let block = null;
  if (name === 'dam') { block = (await loadGlb('data/block.glb')).scene; dress(block, { default: look.concreteMaterial(0xa8a196) }); scene.add(block); }

  const dx = +(q.get('dx') ?? meta.params.tankDx ?? 0.04), speed = { v: 1 };
  const shotT = q.has('t') ? +q.get('t') : null;
  const out = { info: () => '', simT: () => 0 };

  // ---- the dam break's baked run
  if (mode === 'baked') {
    const B = meta.baked?.dam;
    if (!B) throw new Error('no baked run of the dam break in data/meta.json');
    await loadJSON(`data/${B.dir}/cache.json`);
    const { player, white, seconds } = await loadBaked(app, `data/${B.dir}`);
    const water = drawWater(app, player, { view, white, dx: player.dx, whiteRadius: 0.12, surfaceFoam: q.get('foam') === '1', surfaceOpts: { ...WATER } });
    const gate = part('gate'); let t = 0, last = performance.now();
    slider(panel, 'slow motion', 0.1, 1, 1, v => { speed.v = v; }, { format: v => `${(+v).toFixed(2)}x` });
    out.update = () => {
      const now = performance.now(), real = Math.min((now - last) / 1000, 1 / 20); last = now;
      t = shotT !== null ? shotT : (t + real * speed.v) % seconds;
      player.update(t); white.update(t); water.update();
      if (gate) gate.position.y = gateLift(t);
    };
    out.info = () => `baked run · ${seconds.toFixed(1)} s at ${player.manifest.fps} frames a second · ${(B.bytes / 1e6).toFixed(0)} MB · cell ${(player.dx * 100).toFixed(1)} cm`;
    out.simT = () => t;
    return out;
  }

  // ---- the live solver
  const NX = Math.round(LX / dx), NY = Math.round(LY / dx), NZ = Math.round(LZ / dx), Vp = dx ** 3 / 8;
  const sdf = name === 'dam' ? await loadSdf(meta, 'block') : null;
  const column = { min: [0, 0, 0], max: [L.dam.column[0], L.dam.column[1], LZ] };
  const fillVol = name === 'dam' ? L.dam.column[0] * L.dam.column[1] * LZ : name === 'jet' ? LX * L.jets.pool * LZ * 1.5 : LX * L.float.depth * LZ;
  const liquid = createLiquid(renderer, { nx: NX, ny: NY, nz: NZ, dx, origin: [0, 0, 0], particles: Math.ceil(fillVol / Vp * 1.15) + 8192, sdf, pressure: 'multigrid', cycles: 3, minSubsteps: 2, maxSubsteps: 8, maxBodies: name === 'float' ? 8 : 0 });
  const fill = () => {
    if (name === 'dam') liquid.fill(column);
    else if (name === 'jet') liquid.fill({ min: [0, 0, 0], max: [LX, L.jets.pool, LZ] });
    else liquid.fill({ min: [0, 0, 0], max: [LX, L.float.depth, LZ] });
  };
  fill();
  const white = createWhitewater(renderer, liquid, { count: 120000 });
  const water = drawWater(app, liquid, { view, white: white.pool, dx, whiteRadius: +(q.get('spray') ?? 0.2), surfaceFoam: q.get('foam') === '1', surfaceOpts: { ...WATER, radius: dx * +(q.get('radius') ?? 1), smooth: dx * +(q.get('smooth') ?? 3) } });
  let released = 0;   // sim time of the last release (the dam)

  // jets: their nozzles, a speed slider, and an overflow at the back wall that holds the pool's level
  const jets = [];
  if (name === 'jet') {
    const S0 = +(q.get('jet') ?? meta.params.jetSpeed ?? 3);
    for (const n of L.jets.nozzles) jets.push({ n, j: liquid.addJet({ centre: n.at, velocity: n.dir.map(c => c * S0), radius: n.radius }) });
    slider(panel, 'jet speed', 1, 5, S0, v => { for (const { n, j } of jets) j.velocity = n.dir.map(c => c * v); }, { format: v => `${(+v).toFixed(1)} m/s` });
    const P = liquid.buffers.pos, level = L.jets.pool + 0.08;
    liquid.hooks.afterMove.push(Fn(() => {
      const p = P.element(instanceIndex);
      If(p.w.greaterThan(0.5).and(p.z.lessThan(dx * 1.5)).and(p.y.greaterThan(level)).and(p.y.lessThan(level + 0.15)), () => { liquid.tsl.kill(instanceIndex); });
    })().compute(liquid.NP));
  }

  // floating crates: Rapier bodies, two-way with the water
  let world = null, coupler = null, bodies = [], pending = false, worldDt = 0;
  if (name === 'float') {
    const { default: RAPIER } = await import('@dimforge/rapier3d-simd-compat');
    const { coupleBodies } = await import('daedala/solvers/liquid-rigid');
    await RAPIER.init();
    world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    world.createCollider(RAPIER.ColliderDesc.cuboid(LX / 2, 0.05, LZ / 2).setTranslation(LX / 2, -0.05, LZ / 2));
    for (const [hx, hz, px, pz] of [[LX / 2, 0.05, LX / 2, -0.05], [LX / 2, 0.05, LX / 2, LZ + 0.05], [0.05, LZ / 2, -0.05, LZ / 2], [0.05, LZ / 2, LX + 0.05, LZ / 2]]) world.createCollider(RAPIER.ColliderDesc.cuboid(hx, LY, hz).setTranslation(px, LY, pz));
    L.float.crates.forEach((c, k) => {
      const h = c.size.map(v => v / 2), body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(...c.at).setAngvel({ x: 0.4, y: 0.3, z: -0.3 }));
      world.createCollider(RAPIER.ColliderDesc.cuboid(...h).setDensity(c.density).setFriction(0.6), body);
      bodies.push({ body, halfExtents: h, mesh: part(`crate${k}`), c });
    });
    coupler = coupleBodies(liquid, bodies, { addedMass: 0.5, smooth: 0.6 });
    coupler.sync();
    buttons(panel, [['toss the crates', () => {
      bodies.forEach(({ body, c }, k) => { body.setTranslation({ x: c.at[0], y: c.at[1] + 0.25, z: c.at[2] }, true); body.setLinvel({ x: 0, y: 0, z: 0 }, true); body.setAngvel({ x: (k - 1) * 1.5, y: 0.6, z: 1.1 - k * 0.7 }, true); body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true); });
    }]]);
  }
  if (name === 'dam') buttons(panel, [['release again', () => release()]]);
  slider(panel, 'slow motion', 0.1, 1, 1, v => { speed.v = v; }, { format: v => `${(+v).toFixed(2)}x` });
  restartSlider(panel, 'cell (restarts)', 2.5, 8, dx * 100, 0.5, v => `${(+v).toFixed(1)} cm`, v => restartWith({ dx: (v / 100).toFixed(3) }));

  function release() { liquid.relocate([0, 0, 0]); fill(); released = liquid.U.time.value; }
  // (warm every pipeline up first, so nothing compiles mid-run)
  liquid.step(1e-4, 1); white.step(1e-4); water.update();
  const gate = part('gate');
  let last = performance.now(), stats = null, statT = 0;
  out.update = () => {
    const now = performance.now(), real = Math.min((now - last) / 1000, 1 / 30); last = now;
    const tSim = liquid.U.time.value - released;
    let dt = shotT !== null ? (tSim < shotT ? 1 / 60 : 0) : Math.max(real, 1 / 240) * speed.v;
    if (shotT !== null && tSim + dt > shotT) dt = Math.max(shotT - tSim, 0);
    if (dt > 0) {
      if (coupler) coupler.sync();
      liquid.step(dt, 'auto'); white.step(dt);
      if (world) {
        worldDt += dt;
        if (!pending) { pending = true; coupler.apply().then(() => { world.timestep = Math.min(worldDt, 1 / 20); worldDt = 0; world.step(); pending = false; }); }
      }
    }
    for (const b of bodies) { const t = b.body.translation(), r = b.body.rotation(); b.mesh?.position.set(t.x, t.y, t.z); b.mesh?.quaternion.set(r.x, r.y, r.z, r.w); }
    if (gate) gate.position.y = gateLift(liquid.U.time.value - released);
    // the dam break again every twelve seconds (not for a still)
    if (name === 'dam' && shotT === null && liquid.U.time.value - released > 12) release();
    water.update();
    if (now - statT > 1000) { statT = now; liquid.stats().then(s => { stats = s; }); }
  };
  out.info = () => stats ? `${(NX * NY * NZ).toLocaleString()} cells of ${(dx * 100).toFixed(1)} cm · ${stats.alive.toLocaleString()} particles · ${stats.substeps} substeps a frame` : '';
  out.simT = () => liquid.U.time.value - released;
  window.__liquid = liquid;
  return out;
}

// the gate: down until the release, then lifted clear (1.25 m) in a fifth of a second, on up to 1.7 m
export function gateLift(t) { if (t <= 0) return 0; const u = Math.min(t / 0.2, 1), w = Math.min(Math.max((t - 0.2) / 0.6, 0), 1); return 1.25 * u * u * (3 - 2 * u) + 0.45 * w * w * (3 - 2 * w); }
