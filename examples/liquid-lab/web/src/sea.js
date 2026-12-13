// The sea's two scenes: Daedala's liquid set into an open sea (daedala/solvers/liquid-ocean), the sea drawn round it.
//   notch: a slot cut into a sea cliff at the waterline; the box stands in deep water (its floor at sea too), the cliff its
//     back; the swell runs in under the overhang, slaps the back of the slot and drains.
//   pier: a pier's seaward pile in open swell, the box round it, every side and its floor at sea.
// Live (the solver in the page) or baked (a stretch of the biggest sets played from the bake's cache, the drawn sea in step).
// URL: ?swell=, ?period=, ?dx= (restart the run), ?seam=1 (the region's box), ?draw=blend (the sea cut away over the box but a
// band, instead of drawn over it), ?margin=, ?under= (the surface over the sea, for checking).
import * as THREE from 'three/webgpu';
import { Fn, float, vec3, vec4, uniform, texture, Discard, If, smoothstep, mix, color, positionWorld, positionLocal, varying, positionGeometry, cameraViewMatrix, normalize } from 'three/tsl';
import { createOcean } from 'daedala/solvers/ocean';
import { createLiquid } from 'daedala/solvers/liquid';
import { coupleOcean, biggestSets } from 'daedala/solvers/liquid-ocean';
import { createWhitewater } from 'daedala/solvers/liquid-whitewater';
import { loadJSON, slider } from './shell.js';
import { drawWater, loadBaked } from './water.js';
import { loadGlb, loadSdf, dress } from './tank.js';
import * as look from './look.js';

export async function runSea(app, { scene: name, view, mode, meta, q, panel, restartWith, restartSlider }) {
  const { scene, renderer } = app, notch = name === 'notch';
  const L = notch ? meta.layout.notch : meta.layout.pier, P = meta.params;
  look.skyAndSun(app, { sun: notch ? [-115, 18] : [-140, 26], turbidity: 4, rayleigh: 1.6, clouds: 0.45, fogFrom: 60, fogTo: 900, sunIntensity: 2.4, envIntensity: 1.0 });

  // ---- the open sea: a fresh wind sea and the swell (deep water); the swell's height and period are the run's params
  const swellH = +(q.get('swell') ?? P[notch ? 'notchSwell' : 'pierSwell'] ?? L.swell.height), period = +(q.get('period') ?? P[notch ? 'notchPeriod' : 'pierPeriod'] ?? L.swell.period);
  const baked = mode === 'baked' ? meta.baked?.[name] : null;
  if (mode === 'baked' && !baked) throw new Error(`no baked run of the ${name} in data/meta.json`);
  if (baked) await loadJSON(`data/${baked.dir}/cache.json`);
  const B = baked ? await loadBaked(app, `data/${baked.dir}`) : null;
  // (a baked run plays the sea it was made with: the cache's manifest keeps it)
  const oceanOpts = B?.meta.sea?.ocean ?? { ...L.ocean, swell: { height: swellH, period, heading: L.swell.heading } };
  const ocean = createOcean(oceanOpts), level = 0;
  const box = L.box, dx = B ? B.player.dx : +(q.get('dx') ?? P[notch ? 'notchDx' : 'pierDx'] ?? (notch ? 0.1 : 0.09));

  // ---- what stands in it, from the bake's glTF
  const rock = look.rockMaterial({ wetTo: 0.9 }), rockOwn = look.rockMaterial({ wetTo: 0.9, own: true });
  if (notch) {
    // (the slot's walls in their own shade: a cavity, darker the further in)
    const W = positionWorld, inSlot = smoothstep(-0.1, 0.4, W.x).mul(smoothstep(L.slot.max[2] + 0.15, L.slot.max[2] - 0.15, W.z.abs())).mul(smoothstep(L.slot.max[1] + 0.2, L.slot.max[1] - 0.1, W.y)).mul(smoothstep(L.slot.min[1] - 0.3, L.slot.min[1] + 0.1, W.y));
    rock.colorNode = rock.colorNode.mul(mix(float(1), float(0.45), inSlot));
    scene.add(dress((await loadGlb('data/cliff.glb')).scene, { default: rock }, { shadows: false }));
    scene.add(dress((await loadGlb('data/boulders.glb')).scene, { default: rockOwn }, { shadows: false }));
  } else {
    const mats = { timber: look.timberMaterial({ wetTo: 1.4 }), deck: look.timberMaterial({ wetTo: -9, deck: true }), default: look.timberMaterial({ wetTo: 1.4 }) };
    scene.add(dress((await loadGlb('data/pier.glb')).scene, mats, { shadows: false }));
  }
  const sdf = await loadSdf(meta, notch ? 'notch' : 'pile');

  // ---- the sea's clock: the biggest sets running at the box (the first ten minutes searched), or the baked run's
  const centre = [(box.min[0] + box.max[0]) / 2, (box.min[2] + box.max[2]) / 2];
  const t0 = B ? B.meta.sea.time0 : q.has('t0') ? +q.get('t0') : biggestSets(ocean, ...centre, { span: 600, window: 30 });
  const shotT = q.has('t') ? +q.get('t') : null, speed = { v: 1 };

  // ---- the region: live, or the baked run's players
  let source, white, liquid = null, sea = null, whiteSim = null;
  if (B) { source = B.player; white = B.white; }
  else {
    const NX = Math.round((box.max[0] - box.min[0]) / dx), NY = Math.round((box.max[1] - box.min[1]) / dx), NZ = Math.round((box.max[2] - box.min[2]) / dx);
    const sides = Object.fromEntries(['x0', 'x1', 'y0', 'y1', 'z0', 'z1'].map(k => [k, L.sides.includes(k) ? 'flow' : k === 'y1' ? 'open' : 'wall']));
    liquid = createLiquid(renderer, { nx: NX, ny: NY, nz: NZ, dx, origin: box.min, particles: Math.ceil(NX * NZ * (1.3 + 1.2) / dx * 8 * 1.3), perCell: 8, sdf, sides, pressure: 'multigrid', cycles: 3, minSubsteps: 1, maxSubsteps: 4 });
    sea = coupleOcean(renderer, liquid, ocean, { level, sides: L.sides, time: t0 });
    sea.fillToSea();
    whiteSim = createWhitewater(renderer, liquid, { count: 60000, trappedAir: 6, crest: 10, speed: [1.6, 5] });
    source = liquid; white = whiteSim.pool;
  }

  // ---- the drawn sea: a wide grid displaced by the waves, its light from the baked normals; cut away in the notch's slot,
  // where the region's own water is all there is
  const bakedSea = ocean.bake(renderer, 256), seaTime = ocean.tsl.uniforms.time;
  const seaMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.06, metalness: 0, side: THREE.DoubleSide });   // (double-sided: where a steep crest folds its grid over, no hole)
  const tileUV = xz => xz.div(ocean.tile), Nt = texture(bakedSea.normal), startXZ = varying(positionGeometry.xz);
  seaMat.positionNode = Fn(() => { const p = positionLocal, d = ocean.tsl.displacement(p.xz, seaTime); return vec3(p.x.add(d.x), d.y.add(level), p.z.add(d.z)); })();
  seaMat.normalNode = normalize(cameraViewMatrix.mul(vec4(Nt.sample(tileUV(startXZ)).xyz, 0)).xyz);
  const blend = q.get('draw') === 'blend' && !B, fadeSides = L.sides.filter(s => s !== 'y0'), band = sea?.band ?? Math.max(4 * dx, 0.2 * Math.min(...fadeSides.map(s => s[0] === 'x' ? box.max[0] - box.min[0] : box.max[2] - box.min[2])));
  // (inside the slot the drawn sea is cut away: the slot's own water is all there is; its mouth is wherever the rough face
  // stands, a few tenths either side of x = 0)
  const own = notch ? [{ min: [-0.05, -3, L.slot.min[2]], max: [L.slot.max[0] + 0.05, 3, L.slot.max[2]] }] : [];
  const cut = uniform(new THREE.Vector4(1e9, 1e9, -1e9, -1e9));
  if (blend) cut.value.set(box.min[0] + (fadeSides.includes('x0') ? band / 3 : -1), box.min[2] + (fadeSides.includes('z0') ? band / 3 : -1), box.max[0] - (fadeSides.includes('x1') ? band / 3 : -1), box.max[2] - (fadeSides.includes('z1') ? band / 3 : -1));
  else if (own.length) cut.value.set(own[0].min[0], own[0].min[2], own[0].max[0], own[0].max[2]);
  const seaCol = 0x0d3341;
  seaMat.colorNode = Fn(() => {
    const W = positionWorld;
    If(W.x.greaterThan(cut.x).and(W.x.lessThan(cut.z)).and(W.z.greaterThan(cut.y)).and(W.z.lessThan(cut.w)).and(W.y.lessThan(2.5)), () => { Discard(); });
    const fold = Nt.sample(tileUV(startXZ)).w, foam = smoothstep(0.45, 0.1, fold).mul(0.6);
    return vec4(mix(color(seaCol), color(0xdbe4e6), foam), 1);
  })();
  const seaMesh = new THREE.Mesh(new THREE.PlaneGeometry(240, 240, 480, 480).rotateX(-Math.PI / 2), seaMat); seaMesh.frustumCulled = false; scene.add(seaMesh);
  // (the deep water under the box's floor, which the region's water is seen through: the sea's own dark, not the sky)
  const deep = new THREE.Mesh(new THREE.PlaneGeometry(600, 600).rotateX(-Math.PI / 2), new THREE.MeshBasicNodeMaterial({ color: 0x06202a, fog: false })); deep.position.y = box.min[1] - 0.02; scene.add(deep);

  // ---- the region drawn over the sea: its surface (meeting the sea's height and tint toward its sea sides), spray and foam
  const hostH = xz => ocean.tsl.height(xz, seaTime).add(level), seaLin = new THREE.Color(seaCol);
  const water = drawWater(app, source, {
    view, white, dx, whiteRadius: 0.22, particleColors: [0xff7a1a, 0xfff3c0],
    surfaceOpts: {
      absorption: [3, 1.4, 1.1], color: [seaLin.r, seaLin.g, seaLin.b], refraction: 0.03, roughness: 0.06, radius: dx * +(q.get('radius') ?? 1.3), smooth: dx * +(q.get('smooth') ?? 4), sink: 'auto',
      ...(q.get('foam') === '0' ? {} : { foam: white, foamBright: 0.06 }),
      fadeBoxes: [B ? { min: box.min, max: box.max, width: band, sides: fadeSides } : { liquid, width: band, sides: fadeSides }, ...own.flatMap(b => [{ min: b.min, max: b.max, width: 0.6, sides: ['x0'], dither: false }, { min: [b.min[0] - 0.6, b.min[1], b.min[2]], max: [b.min[0], b.max[1], b.max[2]], width: 0.6, sides: ['x1'], dither: false }])],
      ...(blend ? {} : { over: { margin: +(q.get('margin') ?? 0.06), own, under: +(q.get('under') ?? 0.06) } }), host: { height: hostH, color: () => vec3(seaLin.r, seaLin.g, seaLin.b) },
    },
  });
  if (q.get('seam') === '1') { const e = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(...box.max.map((v, a) => v - box.min[a]))), new THREE.LineBasicMaterial({ color: 0xff3300 })); e.position.set(...box.min.map((v, a) => (v + box.max[a]) / 2)); scene.add(e); }

  // ---- controls
  slider(panel, 'slow motion', 0.1, 1, 1, v => { speed.v = v; }, { format: v => `${(+v).toFixed(2)}x` });
  if (!B) {
    restartSlider(panel, 'swell height (restarts)', 0.2, 2.5, swellH, 0.1, v => `${(+v).toFixed(1)} m`, v => restartWith({ swell: (+v).toFixed(1) }));
    restartSlider(panel, 'swell period (restarts)', 4, 14, period, 0.5, v => `${(+v).toFixed(1)} s`, v => restartWith({ period: (+v).toFixed(1) }));
    restartSlider(panel, 'cell (restarts)', notch ? 6 : 5, 16, dx * 100, 0.5, v => `${(+v).toFixed(1)} cm`, v => restartWith({ dx: (v / 100).toFixed(3) }));
  }

  // (warm every pipeline up before running, so nothing compiles mid-run)
  if (liquid) { liquid.step(1e-4, 1); whiteSim.step(1e-4); }
  else { await B.player.settle(0); await B.white.settle(0); }
  bakedSea.step(t0); water.update();
  const out = { simT: () => 0 };
  let t = 0, last = performance.now(), stats = null, statT = 0;
  out.update = () => {
    const now = performance.now(), real = Math.min((now - last) / 1000, 1 / 30); last = now;
    if (liquid) {
      const tSim = liquid.U.time.value;
      let dt = shotT !== null ? Math.min(1 / 60, Math.max(shotT - tSim, 0)) : Math.max(real, 1 / 240) * speed.v;
      if (dt > 0) { liquid.step(dt, 'auto'); whiteSim.step(dt); }
      t = liquid.U.time.value;
      if (now - statT > 1000) { statT = now; liquid.stats().then(s => { stats = s; }); }
    } else {
      t = shotT !== null ? shotT : (t + real * speed.v) % B.seconds;
      B.player.update(t); B.white.update(t);
    }
    bakedSea.step(t0 + t);
    water.update();
  };
  out.simT = () => t;
  const Hs = (ocean.stats.Hs ?? 0).toFixed(2);
  out.info = () => B ? `baked run · ${B.seconds.toFixed(0)} s of the biggest sets · Hs ${Hs} m · ${(baked.bytes / 1e6).toFixed(0)} MB` : stats ? `Hs ${Hs} m · ${(liquid.NX * liquid.NY * liquid.NZ).toLocaleString()} cells of ${(dx * 100).toFixed(1)} cm · ${stats.alive.toLocaleString()} particles` : `Hs ${Hs} m`;
  window.__liquid = liquid;
  return out;
}
