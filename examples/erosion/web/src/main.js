// Eroded world: an island made by Daedala (uplift, streampower, erode, hydrology, occlusion, ecoscatter, conifer, stone),
// lit at golden hour from the light the bake measured, with half a million raindrops on the GPU running down the bake's
// flow field into the rivers.
import { createApp, slider, buttons, loadBin, loadJSON, params } from './shell.js';
import {
  positionGeometry, normalGeometry, Fn, float, vec2, vec3, vec4, uniform, texture, positionWorld, cameraPosition, instanceIndex,
  instancedArray, mix, smoothstep, clamp, dot, normalize, max, min, pow, exp, abs, length, cross, hash, If, select, reflect, uv,
  mx_noise_float, mx_fractal_noise_float, varying, Loop, screenUV, attribute,
} from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const D = './data/';
const U = 0.01;                                     // scene units per metre

const app = await createApp({
  title: 'Eroded world',
  subtitle: 'Plates raise an island, rivers carve it over three million years, rain wears it finer · golden hour · half a million raindrops finding the rivers',
  bloom: false, background: 0x0b0f16,
  camera: { fov: 36, near: 0.1, far: 2500, pos: [42, 14, 40], target: [0, 3, 0] },
  about: {
    what: 'An 8 km island made entirely by Daedala graphs: raised by colliding plates, carved by rivers over three million years, worn by rain, then watered, lit and planted from what those simulations left.',
    model: '<b>uplift</b> (plates and drawn ranges) under a <b>heightfield</b> island; <b>streampower</b> landscape evolution on an 8 m grid; rock ledges and lake basins in a <b>fieldwrangle</b>; <b>erode</b> (hydraulic and thermal). Conifers: <b>conifer</b>, <b>treeskeleton</b>, <b>needles</b>, <b>sweep</b>, <b>reduce</b>. Boulders: <b>stone</b>.',
    simulation: '<b>hydrology</b> fills the lakes to their spill points and routes the rivers; the flow field and the scree, silt and snow masks follow from it. Light baked: the sun by marching the height field toward it, the sky by <b>occlusion</b>. Trees by <b>ecoscatter</b>, boulders by <b>scatter</b>.',
    page: 'Half a million raindrops (WebGPU compute) run down the flow field into glowing rivers, the lakes and the sea; haze, valley mist, water that reflects the mountains.',
    tryit: 'Drag to look round; double-click (or <i>fly</i>) to fly again. Rainfall from a trickle to a storm; <i>flow only</i> shows just the water; <i>haze</i> thins or thickens the air.',
  },
});
const { THREE, renderer, scene, camera, controls, post, scenePass, state } = app;
controls.maxPolarAngle = Math.PI * 0.495; controls.minDistance = 2; controls.maxDistance = 220;

const meta = await loadJSON(D + 'meta.json');
app.expect(meta.bytes);
const N = meta.res, NH = N / 2, W = meta.size * U, SEA = meta.sea * U, SNOW = meta.snowline, TREELINE = SNOW - 110;
const [h16, masksA, masksB, flowRaw, lakeRaw, sunRaw, ambRaw, treeRaw, rockRaw, gltf] = await Promise.all([
  loadBin(D + 'height.bin', Uint16Array), loadBin(D + 'masks_a.bin', Uint8Array), loadBin(D + 'masks_b.bin', Uint8Array),
  loadBin(D + 'flow.bin', Uint8Array), loadBin(D + 'lake_level.bin', Uint16Array), loadBin(D + 'light_sun.bin', Uint8Array),
  loadBin(D + 'light_amb.bin', Uint8Array), loadBin(D + 'trees.bin', Float32Array), loadBin(D + 'rocks.bin', Float32Array),
  new GLTFLoader().loadAsync(D + 'assets.glb')]);

// ---------------------------------------------------------------- data -> textures
const hScale = (meta.hmax - meta.hmin) / 65535 * U, hOff = meta.hmin * U;
const heightAt = i => h16[i] * hScale + hOff;                         // scene units

function dataTex(data, size, format, type, { mip = false, filter = THREE.LinearFilter } = {}) {
  const t = new THREE.DataTexture(data, size, size, format, type);
  t.magFilter = filter; t.minFilter = mip ? THREE.LinearMipmapLinearFilter : filter; t.generateMipmaps = mip;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; t.anisotropy = mip ? 8 : 1; t.needsUpdate = true; return t;
}
// height (half float, scene units) and its gradient (dh/dx, dh/dz)
const hHalf = new Uint16Array(N * N), gHalf = new Uint16Array(N * N * 2), toHalf = THREE.DataUtils.toHalfFloat;
const dxs = W / N;
for (let z = 0; z < N; z++) for (let x = 0; x < N; x++) {
  const i = z * N + x;
  hHalf[i] = toHalf(heightAt(i));
  const xl = x > 0 ? i - 1 : i, xr = x < N - 1 ? i + 1 : i, zu = z > 0 ? i - N : i, zd = z < N - 1 ? i + N : i;
  gHalf[2 * i] = toHalf((h16[xr] - h16[xl]) * hScale / ((xr - xl) * dxs));
  gHalf[2 * i + 1] = toHalf((h16[zd] - h16[zu]) * hScale / ((zd - zu) / N * dxs));
}
const heightTex = dataTex(hHalf, N, THREE.RedFormat, THREE.HalfFloatType);
const gradTex = dataTex(gHalf, N, THREE.RGFormat, THREE.HalfFloatType, { mip: true });
const maskATex = dataTex(masksA, N, THREE.RGBAFormat, THREE.UnsignedByteType, { mip: true });
const maskBTex = dataTex(masksB, N, THREE.RGBAFormat, THREE.UnsignedByteType, { mip: true });
const flowTex = dataTex(flowRaw, N, THREE.RGBAFormat, THREE.UnsignedByteType);
const sunTex = dataTex(sunRaw, N, THREE.RedFormat, THREE.UnsignedByteType, { mip: true });
const ambTex = dataTex(ambRaw, NH, THREE.RGBAFormat, THREE.UnsignedByteType);
const lakeHalf = new Uint16Array(lakeRaw.length); for (let i = 0; i < lakeRaw.length; i++) lakeHalf[i] = toHalf(lakeRaw[i] * hScale + hOff);
const lakeTex = dataTex(lakeHalf, NH, THREE.RedFormat, THREE.HalfFloatType);

// tiling detail: periodic fbm, rg = its slope, b = value, a = ridged value. Gives close-up grain the 8 m bake cannot hold.
const detailTex = (() => {
  const S = 512, h = new Float32Array(S * S); let seed = 1234567;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let o = 0, per = 6, amp = 1; o < 6; o++, per *= 2, amp *= 0.56) {
    const lat = new Float32Array(per * per); for (let i = 0; i < lat.length; i++) lat[i] = rnd();
    for (let y = 0; y < S; y++) {
      const fy = y / S * per, y0 = fy | 0, ty = fy - y0, sy = ty * ty * (3 - 2 * ty), ya = (y0 % per) * per, yb = ((y0 + 1) % per) * per;
      for (let x = 0; x < S; x++) {
        const fx = x / S * per, x0 = fx | 0, tx = fx - x0, sx = tx * tx * (3 - 2 * tx), xa = x0 % per, xb = (x0 + 1) % per;
        h[y * S + x] += amp * ((lat[ya + xa] * (1 - sx) + lat[ya + xb] * sx) * (1 - sy) + (lat[yb + xa] * (1 - sx) + lat[yb + xb] * sx) * sy);
      }
    }
  }
  let lo = 1e9, hi = -1e9; for (const v of h) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const px = new Uint8Array(S * S * 4), c8 = v => Math.max(0, Math.min(255, Math.round(v)));
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const i = y * S + x, v = (h[i] - lo) / (hi - lo);
    const gx = (h[y * S + (x + 1) % S] - h[y * S + (x + S - 1) % S]) / (hi - lo), gy = (h[((y + 1) % S) * S + x] - h[((y + S - 1) % S) * S + x]) / (hi - lo);
    px[4 * i] = c8(127.5 + gx * 1400); px[4 * i + 1] = c8(127.5 + gy * 1400); px[4 * i + 2] = c8(v * 255); px[4 * i + 3] = c8((1 - Math.abs(2 * v - 1)) * 255);
  }
  const t = dataTex(px, S, THREE.RGBAFormat, THREE.UnsignedByteType, { mip: true }); t.wrapS = t.wrapT = THREE.RepeatWrapping; return t;
})();

// ---------------------------------------------------------------- look
const look = {
  sunDir: uniform(new THREE.Vector3(...meta.light.sun_dir).normalize()),
  sunCol: uniform(new THREE.Color(...meta.light.sun_color)), sunI: uniform(3.6),
  ambI: uniform(3.6), ambMax: uniform(meta.light.amb_max),
  fogDensity: uniform(0.0040), fogHeight: uniform(9.0), mistDensity: uniform(0.016), mistHeight: uniform(1.6), haze: uniform(1),
  flowOnly: uniform(0), rain: uniform(0.85), t: uniform(0), glow: uniform(1.0),
};
const wuvOf = p => p.xz.div(W).add(0.5);

// Sky: analytic golden-hour gradient, warm toward the sun, cool opposite; thin lit cirrus on the dome only.
const skyBase = Fn(([dir]) => {
  const d = normalize(dir);
  const y = max(d.y, 0.0);
  const s = max(dot(d, look.sunDir), 0.0);
  const sFlat = max(dot(normalize(vec3(d.x, 0, d.z)), normalize(vec3(look.sunDir.x, 0, look.sunDir.z))), 0.0);
  const toward = pow(sFlat.mul(0.5).add(0.5), 2.4);
  const zenith = vec3(0.045, 0.115, 0.31);
  const horizon = mix(vec3(0.34, 0.37, 0.55), vec3(1.10, 0.56, 0.24), toward);
  const mid = mix(zenith, mix(vec3(0.17, 0.29, 0.52), vec3(0.50, 0.40, 0.43), toward), pow(float(1).sub(y), 2.4));
  const c = mix(mid, horizon, pow(float(1).sub(y), 6.0)).toVar();
  c.addAssign(look.sunCol.mul(pow(s, 12.0).mul(0.26).add(pow(s, 160.0).mul(0.5))));
  return c;
});
const skyColor = Fn(([dir, disc]) => {
  const d = normalize(dir), c = skyBase(d).toVar();
  const s = max(dot(d, look.sunDir), 0.0);
  const q = d.xz.div(max(d.y, 0.0).add(0.16));
  const w = mx_fractal_noise_float(vec3(q.x.mul(0.55).add(q.y.mul(0.25)), q.y.mul(1.7).sub(q.x.mul(0.2)), 3.7), 4, 2.2, 0.55);
  const w2 = mx_fractal_noise_float(vec3(q.x.mul(1.9), q.y.mul(4.5), 9.1), 3, 2.0, 0.5);
  const dens = smoothstep(0.02, 0.62, w.add(w2.mul(0.35))).mul(smoothstep(0.015, 0.14, d.y)).mul(disc);
  const cloud = mix(vec3(0.36, 0.33, 0.46), look.sunCol.mul(vec3(1.25, 1.0, 0.85)).mul(1.15), pow(s.mul(0.5).add(0.5), 2.0).mul(0.85).add(0.15));
  c.assign(mix(c, cloud, dens.mul(0.62)));
  c.addAssign(look.sunCol.mul(pow(s, 3000.0).mul(40.0)).mul(disc));
  return c;
});

// Aerial perspective: thin haze to the horizon plus a low mist that pools in the valleys; both take the sky's colour
// in the view direction, so they glow toward the sun.
const fogTau = (dens, hgt, camY, dirY, d) => {
  const k = dirY.div(hgt), ks = select(abs(k).lessThan(1e-4), float(1e-4), k);
  return dens.mul(exp(camY.div(hgt).negate())).mul(float(1).sub(exp(ks.mul(d).negate()))).div(ks);
};
const atmosphere = Fn(([col, wp]) => {
  const v = wp.sub(cameraPosition), d = length(v), dir = v.div(d);
  const camY = max(cameraPosition.y.sub(SEA), 0.0);
  const tau = fogTau(look.fogDensity, look.fogHeight, camY, dir.y, d).add(fogTau(look.mistDensity, look.mistHeight, camY, dir.y, d)).mul(look.haze);
  const f = float(1).sub(exp(tau.negate()));
  const haze = skyBase(vec3(dir.x, max(dir.y, 0.0).mul(0.3).add(0.02), dir.z));
  const o = mix(col, haze, clamp(f, 0, 1));
  return o.mul(mix(1.0, 0.045, look.flowOnly));
});

const lighting = Fn(([wuv, nrm]) => {                       // direct sun: N.L from the page's normal times the baked soft shadow
  const vis = texture(sunTex, wuv).r;
  return look.sunCol.mul(look.sunI).mul(max(dot(nrm, look.sunDir), 0.0)).mul(vis);
});
const ambient = Fn(([wuv]) => {
  const a = texture(ambTex, wuv).rgb, c = a.mul(a).mul(look.ambMax).mul(look.ambI);
  return mix(c, vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))).mul(vec3(0.92, 0.98, 1.08)), 0.45);
});

// ---------------------------------------------------------------- terrain
const M = N;                                                // mesh vertices per side: one per cell
{
  const pos = new Float32Array(M * M * 3);
  for (let z = 0; z < M; z++) for (let x = 0; x < M; x++) {
    const o = z * M + x, h = heightAt(o);
    pos[3 * o] = ((x + 0.5) / M - 0.5) * W; pos[3 * o + 1] = Math.max(h, SEA - 0.6); pos[3 * o + 2] = ((z + 0.5) / M - 0.5) * W;
  }
  const idx = new Uint32Array((M - 1) * (M - 1) * 6); let k = 0;
  for (let z = 0; z < M - 1; z++) for (let x = 0; x < M - 1; x++) {
    const a = z * M + x, b = a + 1, c = a + M, d = c + 1;
    if ((x + z) & 1) { idx[k++] = a; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = d; }
    else { idx[k++] = a; idx[k++] = c; idx[k++] = d; idx[k++] = a; idx[k++] = d; idx[k++] = b; }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 5, 0), W);
  state.groundAt = (x, z) => {                              // CPU height lookup (scene units) for the camera path
    const fx = Math.min(Math.max((x / W + 0.5) * M - 0.5, 0), M - 1.001), fz = Math.min(Math.max((z / W + 0.5) * M - 0.5, 0), M - 1.001);
    const x0 = fx | 0, z0 = fz | 0, tx = fx - x0, tz = fz - z0, i = z0 * M + x0;
    return (heightAt(i) * (1 - tx) + heightAt(i + 1) * tx) * (1 - tz) + (heightAt(i + M) * (1 - tx) + heightAt(i + M + 1) * tx) * tz;
  };

  const mat = new THREE.MeshBasicNodeMaterial();
  mat.colorNode = Fn(() => {
    const wp = positionWorld, wuv = wuvOf(wp);
    const mA = texture(maskATex, wuv), mB = texture(maskBTex, wuv);
    const steep0 = smoothstep(0.56, 0.70, mA.r);
    const side = vec2(wp.x.add(wp.z), wp.y.mul(1.5));                    // on cliffs project the grain from the side so it does not smear
    const d1 = mix(texture(detailTex, wp.xz.mul(1.3)), texture(detailTex, side.mul(1.3)), steep0);
    const d2 = mix(texture(detailTex, wp.xz.mul(0.23).add(0.37)), texture(detailTex, side.mul(0.23).add(0.37)), steep0);
    const d3 = texture(detailTex, wp.xz.mul(6.1).add(0.71));
    const slope = mA.r, debris = mA.g, sediment = mA.b, snowM = mA.a, acc = mB.r, occ = mB.g, carve = mB.b;
    const cover = texture(ambTex, wuv).a;
    const hM = wp.y.sub(SEA).div(U);                        // metres above the sea
    const n1 = mx_noise_float(wp.xz.mul(0.55)), n2 = d2.b.sub(0.5).mul(2.6), n3 = d1.b.sub(0.5).mul(2.6);
    const rough = mix(0.8, 2.0, smoothstep(0.42, 0.62, mA.r)).mul(float(1).sub(smoothstep(0.3, 0.7, mA.a).mul(0.8)));
    const near = float(1).sub(smoothstep(6.0, 22.0, length(wp.sub(cameraPosition))));
    const gr = texture(gradTex, wuv).xy.add(d2.xy.sub(0.5).mul(0.95).add(d1.xy.sub(0.5).mul(0.6)).add(d3.xy.sub(0.5).mul(0.5).mul(near)).mul(rough));
    const nrm = normalize(vec3(gr.x.negate(), 1.0, gr.y.negate()));

    // rock: warm strata banded by height, tilted and broken by noise
    const band = smoothstep(0.3, 0.7, texture(detailTex, vec2(hM.mul(0.0042).add(n1.mul(0.035)).add(wp.x.mul(0.006)), 0.123)).b);
    const rock = mix(vec3(0.225, 0.185, 0.155), vec3(0.345, 0.275, 0.21), band.mul(0.75).add(d1.a.mul(0.25))).mul(n3.mul(0.10).add(n2.mul(0.10)).add(1.0)).mul(mix(1.0, 0.82, carve)).toVar();
    // vegetation: deep green in the valleys, yellowing alpine meadow, then bare ground
    const alt = smoothstep(60.0, TREELINE, hM.add(n1.mul(80.0)));
    const grass = mix(mix(vec3(0.062, 0.098, 0.032), vec3(0.11, 0.115, 0.04), smoothstep(-0.3, 0.5, n1)), mix(vec3(0.125, 0.15, 0.058), vec3(0.19, 0.165, 0.075), smoothstep(0.35, 0.75, d2.a)), alt).mul(n2.mul(0.28).add(1.0)).mul(n3.mul(0.12).add(1.0));
    const tundra = vec3(0.27, 0.22, 0.16);
    const soil = mix(grass, tundra, smoothstep(SNOW - 160.0, SNOW + 80.0, hM.add(n3.mul(60.0))));
    const steep = smoothstep(0.60, 0.74, slope.add(n2.mul(0.07)).add(smoothstep(SNOW - 250.0, SNOW + 150.0, hM).mul(0.14)));
    const c = mix(soil, rock, steep).toVar();
    const scree = smoothstep(0.30, 0.75, debris).mul(smoothstep(0.18, 0.36, slope));
    c.assign(mix(c, vec3(0.37, 0.33, 0.29).mul(n3.mul(0.16).add(1.0)), scree.mul(0.85)));
    c.assign(mix(c, vec3(0.50, 0.43, 0.31), smoothstep(0.30, 0.85, sediment).mul(0.8)));               // fans, silt
    c.assign(mix(c, vec3(0.035, 0.065, 0.03), cover.mul(0.82)));                                        // ground under the forest
    c.assign(mix(c, vec3(0.19, 0.17, 0.15), smoothstep(0.45, 0.8, acc).mul(0.75)));                     // gravel river beds
    c.assign(mix(c, vec3(0.34, 0.29, 0.21), smoothstep(9.0, 1.0, hM).mul(0.8)));                        // beaches
    const gully = smoothstep(0.12, 0.42, acc).mul(float(1).sub(smoothstep(0.45, 0.7, acc)));          // damp, darker drainage lines
    c.mulAssign(mix(vec3(1.0), vec3(0.72, 0.78, 0.70), gully));
    const snow = smoothstep(0.25, 0.6, snowM.add(n3.mul(0.14)).sub(steep.mul(0.25)));
    c.assign(mix(c, vec3(0.86, 0.90, 0.96), snow));

    const sun = lighting(wuv, nrm);
    const amb = ambient(wuv).mul(mix(0.55, 1.0, occ)).mul(dot(nrm, normalize(vec3(look.sunDir.x.mul(-0.5), 1.0, look.sunDir.z.mul(-0.5)))).mul(0.55).add(0.5));
    const lit = c.mul(sun.add(amb)).toVar();
    // under the water line: absorb red first
    const under = max(float(SEA).sub(wp.y), 0.0).div(U);
    lit.mulAssign(exp(vec3(0.16, 0.07, 0.05).mul(under).negate()));
    return atmosphere(lit, wp);
  })();
  const terrain = new THREE.Mesh(g, mat); terrain.frustumCulled = false; scene.add(terrain);
}

// ---------------------------------------------------------------- sky dome
{
  const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, depthTest: false });
  mat.colorNode = Fn(() => skyColor(positionWorld.sub(cameraPosition), 1.0).mul(mix(1.0, 0.045, look.flowOnly)))();
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1200, 48, 24), mat); sky.renderOrder = -10; sky.frustumCulled = false;
  sky.onBeforeRender = () => sky.position.copy(camera.position); scene.add(sky);
}

// ---------------------------------------------------------------- water: the sea and the lakes hydrology filled
const waterMaterial = isLake => {
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  const shade = Fn(() => {
    const wp = positionWorld, wuv = wuvOf(wp);
    const inside = wuv.x.greaterThan(0.002).and(wuv.x.lessThan(0.998)).and(wuv.y.greaterThan(0.002)).and(wuv.y.lessThan(0.998));
    const ground = texture(heightTex, wuv).r;
    const depth = select(inside, wp.y.sub(ground), float(3.0)).div(U);            // outside the map: 300 m of water
    const deep = float(1).sub(exp(min(depth, 45.0).mul(-0.07)));
    const view = normalize(wp.sub(cameraPosition));
    const dist = length(wp.sub(cameraPosition));
    const q = wp.xz, tt = look.t;
    const rx = mx_noise_float(vec3(q.mul(5.0), tt.mul(0.35))).add(mx_noise_float(vec3(q.mul(17.0).add(7.0), tt.mul(0.6))).mul(0.5));
    const rz = mx_noise_float(vec3(q.mul(5.0).add(31.0), tt.mul(0.35))).add(mx_noise_float(vec3(q.mul(17.0).add(53.0), tt.mul(0.6))).mul(0.5));
    const amp = float(isLake ? 0.035 : 0.06).div(dist.mul(0.02).add(1.0)).mul(float(1).sub(smoothstep(40.0, 160.0, dist).mul(0.8)));
    const nrm = normalize(vec3(rx.mul(amp), 1.0, rz.mul(amp)));
    const r = reflect(view, nrm).toVar(); r.y.assign(abs(r.y));
    const fres = pow(float(1).sub(max(dot(view.negate(), nrm), 0.0)), 5.0).mul(0.96).add(0.04);
    const vis = texture(sunTex, wuv).r;
    // reflected mountains: a short march through the height field along the reflected ray
    const rm = normalize(vec3(view.x, abs(view.y).add(0.015), view.z)).add(vec3(rx, 0.0, rz).mul(amp.mul(0.6)));
    const hit = float(0).toVar(), hp = vec3(0).toVar(), stepLen = float(0.12).toVar(), p = wp.add(rm.mul(0.1)).toVar();
    Loop(26, () => {
      const hh = texture(heightTex, wuvOf(p)).r;
      If(hit.lessThan(0.5).and(p.y.lessThan(hh)), () => { hit.assign(1.0); hp.assign(p.sub(rm.mul(stepLen.mul(0.5)))); });
      p.addAssign(rm.mul(stepLen)); stepLen.mulAssign(1.17);
    });
    const sky = skyColor(r, 1.0).toVar();
    const hwuv = wuvOf(hp);
    const mcol = vec3(0.16, 0.14, 0.11).mul(look.sunCol.mul(look.sunI).mul(texture(sunTex, hwuv).r).mul(0.35).add(ambient(hwuv)));
    const refl = mix(sky, atmosphere(mcol, hp).div(mix(1.0, 0.045, look.flowOnly)), hit);
    const glitter = pow(max(dot(r, look.sunDir), 0.0), 380.0).mul(26.0).add(pow(max(dot(r, look.sunDir), 0.0), 40.0).mul(0.5));
    refl.addAssign(look.sunCol.mul(glitter).mul(vis).mul(float(1).sub(hit)));
    const body = mix(vec3(0.05, 0.15, 0.14), vec3(0.006, 0.03, 0.055), deep).mul(look.sunCol.mul(vis).mul(1.2).add(ambient(wuv)));
    const col = mix(body, refl, fres).toVar();
    const shore = smoothstep(0.0, isLake ? 1.2 : 2.5, depth);
    col.addAssign(vec3(0.5, 0.48, 0.42).mul(smoothstep(1.6, 0.2, depth)).mul(vis.mul(0.8).add(0.2)).mul(0.25));   // pale shallows
    const lakeMask = isLake ? smoothstep(0.25, 0.6, texture(maskBTex, wuv).a) : float(1);
    const opacity = mix(shore.mul(mix(0.82, 1.0, fres)), float(1.0), smoothstep(4.0, 14.0, depth)).mul(lakeMask);
    return vec4(atmosphere(col, wp), opacity);
  })();
  mat.colorNode = shade.rgb; mat.opacityNode = shade.a;
  return mat;
};
{
  const g = new THREE.PlaneGeometry(2400, 2400, 1, 1); g.rotateX(-Math.PI / 2);
  const sea = new THREE.Mesh(g, waterMaterial(false)); sea.position.y = SEA; sea.renderOrder = 1; scene.add(sea);
  // lakes: a coarse grid lifted to the filled level, drawn only where the lake extent is set
  const S = 4, n = N / S, pos = [], idx = [], map = new Int32Array(n * n).fill(-1);
  const ext = (x, z) => masksB[((z * S) * N + x * S) * 4 + 3];
  const level = (x, z) => lakeRaw[Math.min(NH - 1, (z * S) >> 1) * NH + Math.min(NH - 1, (x * S) >> 1)] * hScale + hOff;
  for (let z = 1; z < n - 1; z++) for (let x = 1; x < n - 1; x++) {
    let any = 0; for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) any = Math.max(any, ext(x + dx, z + dz));
    if (any < 20) continue;
    map[z * n + x] = pos.length / 3;
    pos.push(((x * S + 0.5) / N - 0.5) * W, level(x, z), ((z * S + 0.5) / N - 0.5) * W);
  }
  for (let z = 1; z < n - 2; z++) for (let x = 1; x < n - 2; x++) {
    const a = map[z * n + x], b = map[z * n + x + 1], c = map[(z + 1) * n + x], d = map[(z + 1) * n + x + 1];
    if (a >= 0 && b >= 0 && c >= 0 && d >= 0) idx.push(a, c, b, b, c, d);
  }
  if (idx.length) {
    const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); lg.setIndex(idx);
    const lakes = new THREE.Mesh(lg, waterMaterial(true)); lakes.frustumCulled = false; lakes.renderOrder = 2; scene.add(lakes);
  }
  state.lakeTris = idx.length / 3;
}

// ---------------------------------------------------------------- the forest and the boulders
// Each model is drawn in tiles of the island (so the camera's view culls the tiles behind it), near tiles with the full
// model and far ones with its thinned copy. Instances are per-instance attributes (place and size; turn, width, tint) read
// by the material, which turns and places each copy.
const geo = {}; gltf.scene.traverse(o => { if (o.isMesh) geo[o.name] = o.geometry; });
const TILES = 8, NEAR = 18;                                       // tiles a side; full models within this many scene units
const tiles = [];
const instMaterial = (isTree) => {
  const mat = new THREE.MeshBasicNodeMaterial();
  const A = attribute('inst', 'vec4'), B = attribute('inst2', 'vec4');      // x, y, z, size; cos, sin, width, tint
  const turn = (v) => vec3(v.x.mul(B.x).sub(v.z.mul(B.y)), v.y, v.x.mul(B.y).add(v.z.mul(B.x)));
  mat.positionNode = turn(positionGeometry.mul(vec3(B.z, 1, B.z))).mul(A.w).add(A.xyz);
  const vN = varying(turn(normalGeometry.mul(vec3(1.0, B.z, 1.0)))), vTint = varying(B.w), ly = varying(positionGeometry.y);
  const wood = isTree ? varying(attribute('_wood', 'float')) : float(0);
  mat.colorNode = Fn(() => {
    const wp = positionWorld, wuv = wuvOf(wp), n = normalize(vN);
    const base = isTree
      ? mix(mix(vec3(0.020, 0.042, 0.023), vec3(0.068, 0.105, 0.040), ly.mul(0.7).add(vTint.mul(0.4))), vec3(0.09, 0.06, 0.04), wood)
      : mix(vec3(0.25, 0.22, 0.19), vec3(0.40, 0.36, 0.31), vTint);
    const wrap = isTree ? max(dot(n, look.sunDir).mul(0.6).add(0.4), 0.0) : max(dot(n, look.sunDir), 0.0);
    const back = pow(max(dot(normalize(wp.sub(cameraPosition)), look.sunDir), 0.0), 3.0).mul(isTree ? 0.3 : 0.0);   // light through the needles when backlit
    const sun = look.sunCol.mul(look.sunI).mul(wrap.add(back)).mul(texture(sunTex, wuv).r);
    const amb = ambient(wuv).mul(isTree ? mix(0.6, 1.25, ly) : 1.0).mul(n.y.mul(0.3).add(0.7));
    return atmosphere(base.mul(sun.add(amb)), wp);
  })();
  return mat;
};
function scatter(raw, counts, isTree) {
  const mats = { hi: instMaterial(isTree), lo: instMaterial(isTree) };
  let off = 0, total = 0;
  for (const [name, count] of Object.entries(counts)) {
    const buckets = Array.from({ length: TILES * TILES }, () => []);
    for (let i = off; i < off + count; i++) {
      const o = i * 6, tx = Math.min(TILES - 1, Math.max(0, Math.floor((raw[o] / meta.size + 0.5) * TILES))), tz = Math.min(TILES - 1, Math.max(0, Math.floor((raw[o + 2] / meta.size + 0.5) * TILES)));
      buckets[tz * TILES + tx].push(i);
    }
    off += count; total += count;
    buckets.forEach((list, k) => {
      if (!list.length) return;
      const a = new Float32Array(list.length * 4), b = new Float32Array(list.length * 4), c = new THREE.Vector3(), lo = new THREE.Vector3(1e9, 1e9, 1e9), hi = new THREE.Vector3(-1e9, -1e9, -1e9);
      list.forEach((i, j) => {
        const o = i * 6, s = raw[o + 3] * U, tint = raw[o + 5];
        a.set([raw[o] * U, raw[o + 1] * U, raw[o + 2] * U, s], j * 4);
        b.set([Math.cos(raw[o + 4]), Math.sin(raw[o + 4]), isTree ? 0.85 + 0.3 * tint : 1, tint], j * 4);
        lo.min(c.set(raw[o] * U, raw[o + 1] * U, raw[o + 2] * U)); hi.max(c.set(raw[o] * U, raw[o + 1] * U + s, raw[o + 2] * U));
      });
      const ia = new THREE.InstancedBufferAttribute(a, 4), ib = new THREE.InstancedBufferAttribute(b, 4);
      const box = new THREE.Box3(lo, hi), sphere = box.getBoundingSphere(new THREE.Sphere()); sphere.radius += 0.3;
      const pair = {};
      for (const lod of ['hi', 'lo']) {
        const src = geo[lod === 'hi' ? name : `${name}_lo`], g = new THREE.BufferGeometry();
        for (const [k2, v] of Object.entries(src.attributes)) g.setAttribute(k2, v);
        g.setIndex(src.index); g.setAttribute('inst', ia); g.setAttribute('inst2', ib);
        g.boundingSphere = sphere; g.boundingBox = box;
        const m = new THREE.Mesh(g, mats[lod]); m.count = list.length; scene.add(m);
        pair[lod] = m;
      }
      tiles.push({ ...pair, center: sphere.center, radius: sphere.radius });
    });
  }
  return total;
}
state.trees = scatter(treeRaw, meta.counts.trees, true);
state.rocks = scatter(rockRaw, meta.counts.rocks, false);
const pickLod = () => { for (const t of tiles) { const near = camera.position.distanceTo(t.center) - t.radius < NEAR; t.hi.visible = near; t.lo.visible = !near; } };

// ---------------------------------------------------------------- rain: compute particles on the flow field
const COUNT = Math.round(parseFloat(params.get('n') ?? 520000));
const posBuf = instancedArray(COUNT, 'vec4');        // xyz world, w = fade 0..1
const datBuf = instancedArray(COUNT, 'vec4');        // vx, vz, brightness, age
const dtU = uniform(1 / 60), seedU = uniform(0, 'uint');
const lifeOf = i => hash(i.add(977)).mul(26.0).add(14.0);

// (inlined) a drop is born at a random spot on land; over water it stays unborn and tries again next frame
const spawn = (p, d, salt) => {
  const s0 = instanceIndex.add(seedU).add(salt);
  const cuv = vec2(hash(s0), hash(s0.add(7919))).mul(0.94).add(0.03);
  const f = texture(flowTex, cuv);
  const wxz = cuv.sub(0.5).mul(W);
  If(f.w.lessThan(0.15), () => {
    p.assign(vec4(wxz.x, texture(heightTex, cuv).r, wxz.y, 0.0));
    d.assign(vec4(0.0, 0.0, 0.0, hash(s0.add(13)).mul(-1.5)));
  });
};

const update = Fn(() => {
  const p = posBuf.element(instanceIndex), d = datBuf.element(instanceIndex);
  const active = float(instanceIndex).div(COUNT).lessThan(look.rain);
  const f = texture(flowTex, wuvOf(p.xyz));
  const dir = f.xy.mul(2.0).sub(1.0), acc = f.z, wat = f.w;
  const speed = mix(0.45, 2.3, pow(acc, 1.4)).mul(hash(instanceIndex).mul(0.5).add(0.75));
  const vel = mix(d.xy, dir.mul(speed), float(1).sub(exp(dtU.mul(-5.0)))).toVar();
  const np = p.xz.add(vel.mul(dtU)).toVar();
  const nuv = np.div(W).add(0.5).toVar();
  const age = d.w.add(dtU).toVar();
  const out = nuv.x.lessThan(0.01).or(nuv.x.greaterThan(0.99)).or(nuv.y.lessThan(0.01)).or(nuv.y.greaterThan(0.99));
  const alive = age.greaterThan(0.0).and(age.lessThan(lifeOf(instanceIndex).sub(1.2))).and(wat.lessThan(0.2)).and(out.not()).and(active);
  const fade = mix(p.w, select(alive, float(1), float(0)), float(1).sub(exp(dtU.mul(select(alive, float(2.0), float(9.0))).negate()))).toVar();
  const bright = mix(d.z, smoothstep(0.02, 0.85, acc), float(1).sub(exp(dtU.mul(-2.5))));
  p.assign(vec4(np.x, texture(heightTex, nuv).r, np.y, fade));
  d.assign(vec4(vel, bright, age));
  If(age.greaterThan(0.0).and(alive.not()).and(fade.lessThan(0.02)), () => {
    p.w.assign(0.0);
    If(active, () => { spawn(p, d, 0); });
  });
})().compute(COUNT);

const init = Fn(() => {
  const p = posBuf.element(instanceIndex), d = datBuf.element(instanceIndex);
  p.assign(vec4(0, -50, 0, 0)); d.assign(vec4(0, 0, 0, 1));
  spawn(p, d, 31);
  d.w.assign(hash(instanceIndex.add(5)).mul(lifeOf(instanceIndex)).mul(0.9));      // staggered ages so births are spread out
})().compute(COUNT);

{
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
  const P = posBuf.toAttribute(), Dt = datBuf.toAttribute();
  const c = P.xyz, g = texture(gradTex, wuvOf(c)).xy;
  const sp = length(Dt.xy), dxz = Dt.xy.div(max(sp, 1e-4));
  const dir = normalize(vec3(dxz.x, dot(g, dxz), dxz.y));
  const toCam = cameraPosition.sub(c), dist = length(toCam);
  const side = normalize(cross(dir, toCam));
  const w0 = mix(0.008, 0.022, Dt.z), width = max(w0, dist.mul(0.0007));
  const len = clamp(sp.mul(0.24), 0.05, 0.6).add(width);
  const up = normalize(vec3(g.x.negate(), 1.0, g.y.negate()));
  mat.positionNode = c.add(dir.mul(positionGeometry.x.mul(len))).add(side.mul(positionGeometry.y.mul(width))).add(up.mul(0.035)).add(toCam.div(dist).mul(0.05));
  const vNear = varying(smoothstep(0.5, 3.0, dist)), vFade = varying(P.w), vBright = varying(Dt.z), vWidthK = varying(w0.div(width)), vRnd = varying(hash(instanceIndex.add(3)));
  mat.colorNode = Fn(() => {
    const q = uv().sub(0.5).mul(2.0);
    const a = float(1).sub(q.y.mul(q.y)).mul(float(1).sub(pow(abs(q.x), 3.0)));
    const col = mix(vec3(0.06, 0.36, 0.95), vec3(0.42, 0.88, 1.0), smoothstep(0.1, 0.9, vBright));
    const k = mix(0.012, 0.17, pow(vBright, 1.6)).mul(vFade).mul(vWidthK).mul(vNear).mul(a).mul(vRnd.mul(0.6).add(0.7));
    return col.mul(k).mul(look.glow).mul(mix(1.6, 2.6, look.flowOnly));
  })();
  const rain = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat); rain.count = COUNT; rain.frustumCulled = false; rain.renderOrder = 5; scene.add(rain);
}

// ---------------------------------------------------------------- post: bloom + a light grade
{
  const col = scenePass.getTextureNode('output');
  const glow = bloom(col, 0.32, 0.45, 1.1);
  const graded = Fn(() => {
    const c = col.add(glow).rgb.toVar();
    const v = screenUV.sub(0.5), vig = float(1).sub(dot(v, v).mul(0.75));
    c.mulAssign(vig);
    const l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c.assign(mix(vec3(l), c, 1.10));
    c.assign(mix(c, c.mul(c).mul(1.45), 0.18));                                                   // a little more contrast under the tone map
    c.mulAssign(mix(vec3(0.94, 0.98, 1.08), vec3(1.05, 1.0, 0.93), smoothstep(0.0, 0.6, l)));    // cool shadows, warm highlights
    return vec4(c, 1.0);
  })();
  post.outputNode = graded; post.needsUpdate = true;
}
renderer.toneMappingExposure = 1.0;

// ---------------------------------------------------------------- camera: a slow closed flight on the clock
const PERIOD = 120;
const keys = [   // [x, y, z, look-at x, y, z]  (scene units; y is raised automatically where the ground is in the way)
  [44, 12, -34, 6, 4, -2],          // offshore in the south-east, coming in toward the range
  [26, 8, -24, 4, 6, 0],            // over the southern foothills, the peaks ahead
  [8, 7, -26, 2, 7, 4],             // low up the southern valley under the summit
  [-10, 10, -28, 4, 6, 2],          // climbing the south-west flank, the sun raking across the ridges
  [-32, 14, -16, 2, 6, 4],          // west: the sun behind, the range front-lit
  [-32, 16, 14, 0, 5, 2],           // north-west, the coast and a lake below
  [-8, 18, 36, 4, 5, 0],            // north, high
  [18, 13, 32, 8, 3, 10],           // down into the north-east valleys
  [42, 10, 12, 4, 6, 0],            // east, looking back into the sun
];
const mk = f => new THREE.CatmullRomCurve3(keys.map(f), true, 'centripetal');
const camCurve = mk(k => new THREE.Vector3(k[0], k[1], k[2]));
const tgtCurve = mk(k => new THREE.Vector3(k[3], k[4], k[5]));
let auto = !params.get('cam') && !params.has('notour');
const vp = new THREE.Vector3(), vt = new THREE.Vector3();
let tourBtn = null;
const setAuto = on => { auto = on; tourBtn?.classList.toggle('on', on); };
controls.addEventListener('start', () => setAuto(false));
renderer.domElement.addEventListener('dblclick', () => setAuto(true));
const seek0 = state.seek.bind(state); state.seek = t => { setAuto(true); seek0(t); };
function flyCamera(t) {
  const u = ((t / PERIOD) % 1 + 1) % 1;
  camCurve.getPoint(u, vp); tgtCurve.getPoint(u, vt);
  let clear = SEA + 0.6;
  for (let a = 0; a < 8; a++) clear = Math.max(clear, state.groundAt(vp.x + Math.cos(a * 0.785) * 0.8, vp.z + Math.sin(a * 0.785) * 0.8) + 0.45);
  vp.y = Math.max(vp.y, clear);
  camera.position.copy(vp); controls.target.copy(vt); camera.lookAt(vt);
}

// ---------------------------------------------------------------- controls
slider(app.panel, 'rainfall', 0, 1, look.rain.value, v => { look.rain.value = v; });
slider(app.panel, 'flow only', 0, 1, 0, v => { look.flowOnly.value = v; });
slider(app.panel, 'haze', 0, 2.5, 1, v => { look.haze.value = v; });
tourBtn = buttons(app.panel, [['fly', () => setAuto(!auto)]])[0]; tourBtn.classList.toggle('on', auto);
if (params.get('flow')) look.flowOnly.value = parseFloat(params.get('flow'));
if (params.get('rain')) look.rain.value = parseFloat(params.get('rain'));
if (params.get('haze')) look.haze.value = parseFloat(params.get('haze'));
Object.assign(state, { particles: COUNT, flowOnly: v => { look.flowOnly.value = v; }, rain: v => { look.rain.value = v; }, isAuto: () => auto });

// let the rivers form before the first frame (the rain itself is live state and keeps running while time is frozen)
await renderer.computeAsync(init);
dtU.value = 1 / 30;
for (let i = 0; i < 700; i++) { seedU.value = (seedU.value + 2654435) >>> 0; renderer.compute(update); }
state.warm = true;
state.sample = async (n = 6) => {             // read a few drops back from the GPU (debugging / checks)
  const a = new Float32Array(await renderer.getArrayBufferAsync(posBuf.value)), b = new Float32Array(await renderer.getArrayBufferAsync(datBuf.value));
  let vis = 0; for (let i = 0; i < COUNT; i++) if (a[4 * i + 3] > 0.5) vis++;
  return { visible: vis, pos: Array.from(a.slice(0, 4 * n)).map(v => +v.toFixed(3)), dat: Array.from(b.slice(0, 4 * n)).map(v => +v.toFixed(3)) };
};

let lastReal = performance.now();
app.start(c => {
  const now = performance.now(), real = Math.min((now - lastReal) / 1000, 0.05); lastReal = now;
  look.t.value = c.t;
  if (auto) flyCamera(c.t);
  pickLod();
  dtU.value = real; seedU.value = (seedU.value + 2654435) >>> 0;
  renderer.compute(update);
});
