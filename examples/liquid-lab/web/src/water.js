// Drawing Daedala's liquid three ways (the views), for a live solver or a cache player alike:
//   surface    a smooth surface made in screen space from the particles (daedala/solvers/liquid-surface): refraction,
//              absorption by depth, reflections, foam; the whitewater as spray, foam and bubbles
//   mesh       the liquid meshed on the GPU by marching tetrahedra (daedala/solvers/liquid-mesh; live only)
//   particles  the particles themselves, coloured by speed
import * as THREE from 'three/webgpu';
import { Fn, vec3, vec4, uv, color, mix, cameraViewMatrix, cameraProjectionMatrix } from 'three/tsl';
import { createLiquidSurface, whitewaterMesh } from 'daedala/solvers/liquid-surface';
import { createLiquidMesh } from 'daedala/solvers/liquid-mesh';

// source: a liquid or a cache player; white: a whitewater pool (or its player); surfaceOpts: createLiquidSurface's options
export function drawWater(app, source, { view = 'surface', white = null, dx, surfaceOpts = {}, surfaceFoam = true, whiteRadius = 0.18, particleColors = [0x1a5fa8, 0xe6f4ff], renderOrder = 5 } = {}) {
  const { renderer, scene } = app, out = { update() {}, meshes: [] };
  if (view === 'mesh' && source.buffers?.cells) {
    const lm = createLiquidMesh(renderer, source, { maxTriangles: 400000 });
    const mat = lm.mesh.material; if (mat) { mat.color?.set?.(0x2a8fb8); mat.roughness = 0.08; mat.metalness = 0; }
    scene.add(lm.mesh); out.meshes.push(lm.mesh); out.update = () => lm.update();
  } else if (view === 'particles') {
    const pa = source.buffers.pos.toAttribute(), va = source.buffers.vel.toAttribute(), pm = new THREE.MeshStandardNodeMaterial({ roughness: 0.35 });
    const r = dx * 0.32;
    pm.vertexNode = Fn(() => { const vc = cameraViewMatrix.mul(vec4(pa.xyz, 1)).xyz, q = uv().mul(2).sub(1); return pa.w.greaterThan(0.5).select(cameraProjectionMatrix.mul(vec4(vc.add(vec3(q.mul(r), 0)), 1)), vec4(0, 0, -2, 1)); })();
    pm.colorNode = mix(color(particleColors[0]), color(particleColors[1]), va.xyz.length().div(3).clamp());
    const sp = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), pm); sp.count = source.NP; sp.frustumCulled = false; scene.add(sp); out.meshes.push(sp);
  } else {
    const surface = createLiquidSurface(renderer, source, { ...(white && surfaceFoam ? { foam: white } : {}), radius: dx, smooth: dx * 3, scale: 0.75, ...surfaceOpts });
    surface.mesh.renderOrder = renderOrder; scene.add(surface.mesh); out.meshes.push(surface.mesh); out.surface = surface;
    out.update = () => surface.update(app.camera);
  }
  if (white && view !== 'particles') {
    const ww = whitewaterMesh(white, { radius: dx * whiteRadius }); ww.mesh.renderOrder = renderOrder + 1; scene.add(ww.mesh); out.meshes.push(ww.mesh); out.white = ww;
  }
  return out;
}

// a cache player and its whitewater's (the liquid op's `cache: { whitewater: true }` writes it beside, in whitewater/)
export async function loadBaked(app, dir) {
  const { createCachePlayer } = await import('daedala/cache');
  const player = createCachePlayer(app.renderer, { url: dir, loop: true, ahead: 3 });
  await player.ready;
  const white = createCachePlayer(app.renderer, { url: `${dir}/whitewater`, loop: true, ahead: 3 });
  await white.ready;
  return { player, white, meta: player.manifest.meta ?? {}, seconds: player.manifest.frames / player.manifest.fps };
}
