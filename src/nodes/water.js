// Rivers and lakes for a page (three.js TSL): a surface that moves with its flow, shows the bed through its depth, reflects
// what stands round it as well as the sky, and whitens where it is shallow, fast or broken.
//
// rippleTexture({ size = 256, seed = 1, waves = 64, kMin = 2, kMax = 24, slope = 0.5 }) -> THREE.DataTexture
//   A tileable surface of small waves: a sum of waves with whole numbers of cycles across the tile (so it repeats without a
//   seam), amplitudes falling with wavenumber as a wind-sea's do. rg: the normal's x and z (0.5 is flat), b: its y, a: the
//   height (0..1). Mipmapped, repeating.
// flowNormal({ tex, pos, flow, time, layers, strength = 1, level }) -> { normal: vec3 (world, y up), height: float }
//   The ripples carried by the water (flow-map advection, Vlachos 2010): for each layer [tile (m), cycle (s), weight], two
//   copies of the texture slide downstream at the flow's velocity (pos: world xz, flow: m/s as a vec2), each starting over
//   every cycle, half a cycle apart, cross-faded so neither restart shows; each point's phase is offset by noise so the
//   restarts never sweep the river together, and the blend keeps the ripples' contrast (divided by the weights' length), so
//   the surface does not pulse. Default layers: large slow swirls and small quick ripples; a fourth number in a layer,
//   stretch, lays it along the flow with features that many times longer down the current (a river's streaks). A weight
//   may be a node (fade fine layers out with distance before they alias).
//   level: a mip level (compute).
// sceneViewZ(uv) -> float: the view-space z (negative, metres) of what the depth buffer holds at a screen uv, for any of
//   three's depth buffers (standard, reversed, logarithmic). In a transparent material it reads the opaque scene's depth.
// screenReflection({ positionView, normalView | directionView, steps = 20, maxDistance = 250, thickness = 3, color }) ->
//   { color: vec3, hit: float 0..1 }: the reflected ray marched through the depth buffer in view space (each step farther
//   than the last; a hit only where the ray crosses from in front of the scene to behind it by less than `thickness`, then
//   a few halvings at the crossing); hit fades at the screen's edges and with distance. color(uv) reads
//   the scene's colour (default: three's viewportSharedTexture). For water give directionView yourself, kept above the
//   surface's plane (a ripple can tilt a ray down into the bed, which the depth buffer holds under the water), and level,
//   the surface's world height: a hit counts only where what the camera sees at that pixel stands above it (else the ray
//   would strike the bed seen through the water).
// waterBody({ medium, path, depth }) -> { transmit: vec3, body: vec3 }: what the water lets through along a path of
//   `path` metres, and the light it scatters back from a depth `depth` (from daedala/solvers/medium's createMedium: the
//   river's own colour, not a tint).
// flowBlendJS(t, cycle, jitter) -> { w0, w1, f0, f1 }: the cross-fade's weights and phases (plain JS, for checks).
import * as THREE from 'three/webgpu';
import { Fn, float, vec2, vec3, vec4, fract, abs, max, min, mix, sqrt, normalize, texture, clamp, smoothstep, length, dot, reflect, If, Loop, Break, screenUV, viewportSharedTexture, viewportDepthTexture, cameraNear, cameraFar, cameraProjectionMatrix, cameraWorldMatrix, perspectiveDepthToViewZ, logarithmicDepthToViewZ, select } from 'three/tsl';
import { valueNoise } from './ground.js';

const node = v => (typeof v === 'number' ? float(v) : v);
const mix32 = h => { h = Math.imul(h ^ (h >>> 16), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35); return (h ^ (h >>> 16)) >>> 0; };

// ---- a tile of ripples
export function rippleTexture({ size = 256, seed = 1, waves = 64, kMin = 2, kMax = 24, slope = 0.5 } = {}) {
  const W = [];
  let rnd = (seed * 2654435761) >>> 0; const r = () => { rnd = mix32(rnd + 0x9e3779b9); return rnd / 4294967296; };
  while (W.length < waves) {
    const kx = Math.round((r() * 2 - 1) * kMax), kz = Math.round((r() * 2 - 1) * kMax), k = Math.hypot(kx, kz);
    if (k < kMin || k > kMax) continue;
    W.push({ kx, kz, a: Math.pow(k, -1.6) * (0.6 + 0.8 * r()), ph: r() * Math.PI * 2 });
  }
  const h = new Float32Array(size * size), gx = new Float32Array(size * size), gz = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let v = 0, dx = 0, dz = 0; const u = x / size, w = y / size;
    for (const q of W) { const t = 2 * Math.PI * (q.kx * u + q.kz * w) + q.ph, c = Math.cos(t), s = Math.sin(t); v += q.a * c; dx -= q.a * s * 2 * Math.PI * q.kx; dz -= q.a * s * 2 * Math.PI * q.kz; }
    const j = y * size + x; h[j] = v; gx[j] = dx; gz[j] = dz;
  }
  // (the slopes scaled so their root mean square is `slope`)
  let ss = 0, lo = Infinity, hi = -Infinity; for (let j = 0; j < h.length; j++) { ss += gx[j] * gx[j] + gz[j] * gz[j]; lo = Math.min(lo, h[j]); hi = Math.max(hi, h[j]); }
  const k = slope / Math.sqrt(ss / h.length), data = new Uint8Array(size * size * 4);
  for (let j = 0; j < h.length; j++) {
    const nx = -gx[j] * k, nz = -gz[j] * k, l = Math.hypot(nx, 1, nz);
    data[j * 4] = Math.round((nx / l * 0.5 + 0.5) * 255); data[j * 4 + 1] = Math.round((nz / l * 0.5 + 0.5) * 255); data[j * 4 + 2] = Math.round(1 / l * 255); data[j * 4 + 3] = Math.round((h[j] - lo) / (hi - lo) * 255);
  }
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  Object.assign(t, { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, magFilter: THREE.LinearFilter, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true, anisotropy: 16, colorSpace: THREE.NoColorSpace });
  t.needsUpdate = true;
  return t;
}

// ---- ripples carried by the flow
export const flowBlendJS = (t, cycle = 1, jitter = 0) => { const T = t / cycle + jitter, f0 = T - Math.floor(T), f1 = (T + 0.5) - Math.floor(T + 0.5), w0 = 1 - Math.abs(2 * f0 - 1); return { f0, f1, w0, w1: 1 - w0 }; };
const LAYERS = [[7, 2.4, 1], [2.2, 1.0, 0.6]];
export function flowNormal({ tex, pos, flow, time, layers = LAYERS, strength = 1, level = null }) {
  const tap = q => (level == null ? texture(tex, q) : texture(tex, q).level(node(level)));
  const jit = valueNoise(pos.div(9), 71);
  let d = vec2(0), h = float(0), wsum = float(0);
  const sp = length(flow), dir = select(sp.greaterThan(1e-4), flow.div(max(sp, 1e-4)), vec2(1, 0)), perp = vec2(dir.y.negate(), dir.x);
  layers.forEach(([tile, cycle, weight, stretch = 1], i) => {
    const T = node(time).div(cycle).add(jit).add(i * 0.37), f0 = fract(T), f1 = fract(T.add(0.5));
    const w0 = float(1).sub(abs(f0.mul(2).sub(1))), w1 = float(1).sub(w0);
    // (each copy slid downstream by the distance the water moved since it started; the second copy offset across the tile.
    // A stretched layer is laid out along the flow, its features `stretch` times longer down the current than across it:
    // the streaks of a moving river)
    let s0, s1, rot;
    if (stretch === 1) {
      s0 = tap(pos.sub(flow.mul(f0.mul(cycle))).div(tile)); s1 = tap(pos.sub(flow.mul(f1.mul(cycle))).div(tile).add(vec2(0.37, 0.71)));
      rot = v => v;
    } else {
      const q = vec2(dot(pos, dir).div(stretch), dot(pos, perp));
      s0 = tap(q.sub(vec2(sp.mul(f0.mul(cycle)).div(stretch), 0)).div(tile)); s1 = tap(q.sub(vec2(sp.mul(f1.mul(cycle)).div(stretch), 0)).div(tile).add(vec2(0.37, 0.71)));
      rot = v => dir.mul(v.x.div(stretch)).add(perp.mul(v.y));
    }
    // (the deviations from flat blended so their spread stays the same whatever the weights)
    const k = float(1).div(sqrt(w0.mul(w0).add(w1.mul(w1))));
    d = d.add(rot(s0.xy.sub(0.5).mul(w0).add(s1.xy.sub(0.5).mul(w1)).mul(k).mul(node(weight).mul(2))));
    h = h.add(s0.w.sub(0.5).mul(w0).add(s1.w.sub(0.5).mul(w1)).mul(k).mul(node(weight)));
    wsum = wsum.add(node(weight));
  });
  const dd = d.mul(node(strength));
  return { normal: normalize(vec3(dd.x, 1, dd.y)), height: h.div(max(wsum, 1e-4)).add(0.5) };
}

// ---- the scene behind a transparent surface
// (the copy of the depth buffer must have the buffer's format: a reversed buffer is 32-bit float)
// (one node for every read of it: each viewportDepthTexture node copies the whole buffer for itself, once a render)
let depthCopy = null, depthRead = null;
const depthReadFor = renderer => { depthCopy ??= new THREE.DepthTexture(); depthCopy.type = renderer.reversedDepthBuffer ? THREE.FloatType : THREE.UnsignedIntType; return (depthRead ??= viewportDepthTexture(screenUV, null, depthCopy)); };
export const sceneViewZ = Fn(([uv], builder) => {
  const z = depthReadFor(builder.renderer).sample(uv).x;
  if (builder.renderer.logarithmicDepthBuffer) return logarithmicDepthToViewZ(z, cameraNear, cameraFar);
  return perspectiveDepthToViewZ(z, cameraNear, cameraFar);
});
const toScreen = q => { const c = cameraProjectionMatrix.mul(vec4(q, 1)), n = c.xy.div(c.w); return vec2(n.x.mul(0.5).add(0.5), n.y.mul(-0.5).add(0.5)); };
export function screenReflection({ positionView, normalView = null, directionView = null, steps = 20, maxDistance = 250, thickness = 3, level = null, color = uv => viewportSharedTexture(uv).rgb }) {
  const r = Fn(() => {
    const P = positionView, R = directionView ? normalize(directionView) : normalize(reflect(normalize(P), normalView));
    const t = float(0.6).toVar(), tPrev = float(0).toVar(), hit = float(0).toVar(), uvHit = vec2(0).toVar(), wasFront = float(1).toVar();
    const grow = Math.pow(maxDistance / 0.6, 1 / steps);
    Loop(steps, () => {
      const Q = P.add(R.mul(t)), uv = toScreen(Q);
      If(uv.x.lessThan(0).or(uv.x.greaterThan(1)).or(uv.y.lessThan(0)).or(uv.y.greaterThan(1)).or(Q.z.greaterThan(-0.05)), () => { Break(); });
      const sz = sceneViewZ(uv), behind = sz.sub(Q.z);
      // (a crossing only: in front at the last step, behind now, and not by more than the surface could be thick, else the
      // ray has passed under something rather than into it)
      // (with a level: what the camera sees at that pixel must stand above it; under a transparent surface the depth buffer
      // holds the bed, which a reflected ray would otherwise strike from above)
      const above = level == null ? Q.z.lessThan(1e9) : cameraWorldMatrix.mul(vec4(Q.mul(sz.div(min(Q.z, -1e-4))), 1)).y.greaterThan(node(level).add(0.05));
      If(behind.greaterThan(0).and(wasFront.greaterThan(0.5)).and(behind.lessThan(max(thickness, t.mul(0.04)))).and(above), () => {
        // (halve back to the crossing)
        const lo = tPrev.toVar(), hi = t.toVar();
        Loop(4, () => { const m = lo.add(hi).mul(0.5), Qm = P.add(R.mul(m)), bm = sceneViewZ(toScreen(Qm)).sub(Qm.z); If(bm.greaterThan(0), () => { hi.assign(m); }).Else(() => { lo.assign(m); }); });
        const uvh = toScreen(P.add(R.mul(hi))), edge = min(min(uvh.x, float(1).sub(uvh.x)), min(uvh.y, float(1).sub(uvh.y)));
        uvHit.assign(uvh); hit.assign(smoothstep(0, 0.08, edge).mul(smoothstep(maxDistance, maxDistance * 0.5, hi)));
        Break();
      });
      wasFront.assign(select(behind.lessThan(0), float(1), float(0)));
      tPrev.assign(t); t.mulAssign(grow);
    });
    return vec4(color(uvHit), hit);
  })();
  return { color: r.xyz, hit: r.w };
}

// ---- what the water does to light
export function waterBody({ medium, path, depth }) { return { transmit: medium.beam(path), body: medium.body(depth) }; }
