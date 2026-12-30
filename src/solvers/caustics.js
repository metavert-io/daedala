// Caustics: the light a moving water surface focuses on what lies under it, by the density of refracted rays, two ways.
// 'jacobian' (the default, for pages): each ray of a grid is bent at the surface by Snell's law, and the light where it lands
// at a depth is the area its share of the surface spreads over there: 1 / det(I + D grad s), s the bent ray's sideways run
// per metre down. Noise-free and sharp at any resolution (the bright lines are where neighbouring rays cross); past a focus,
// where rays from several places land together, it counts only the nearest. 'splat' (exact, for checking): Sunlight comes
// down through the surface on a fine grid of rays; each is bent at the surface by Snell's law (at the water's index for red, green and blue, so the brightest
// lines fringe with colour a little at depth) and followed down to a set of depths, where it lands and is counted (each ray
// shared between the four texels round where it lands). Where the surface's curves gather rays the count is high: the bright
// net on the sand; where they spread, low. A flat surface sends every texel the same light: the mean is 1 at every depth.
// The counts are smoothed a little and stored in a 3D texture (x, z over a repeating tile, depth across its slices), which
// a page's materials sample through node(p): the light at any world point below the surface, between the depth slices
// by interpolation. Written in three.js TSL: headless in Daedala's caustics op, live in a page every frame.
//
// createCaustics(renderer, { height: (xz) => TSL height of the surface above its mean level (a function of the caller's own
// time uniform, such as createOcean's tsl.height with its time), tile (m: the surface repeats over it), origin: [x, z] (the
// tile's corner), res (texels per side), rays (per texel per side), depths (m below the mean level), ior, dispersion (0: one
// index for all three colours), sun: [x, y, z] (toward the sun), level (the mean water level, y), fade (m: below the deepest
// slice the light evens out over this), method: 'jacobian' | 'splat', brightest (jacobian: the most a texel gets), iterations
// (jacobian: steps finding where a texel's light came from) })
// -> { update(), texture, node(p) -> TSL vec3 (the light's gain, 1 on average), U: { sun, level, origin (the tile's corner: a
// uniform, so a page can move the tile with its camera over water that does not repeat) }, readback() -> { slices: [Float32Array res*res*3] } }
import * as THREE from 'three/webgpu';
import { Fn, If, Loop, float, int, uint, vec2, vec3, vec4, ivec2, uvec3, instancedArray, instanceIndex, uniform, floor, fract, clamp, mix, max, min, normalize, refract, smoothstep, texture3D, textureStore, atomicAdd, atomicStore, atomicLoad } from 'three/tsl';

export function createCaustics(renderer, o) {
  const R = o.res ?? 256, K = o.rays ?? 2, tile = o.tile ?? 16, depths = (o.depths ?? [1, 2.5, 5, 10, 20]).slice().sort((a, b) => a - b), S = depths.length;
  const ox = o.origin?.[0] ?? 0, oz = o.origin?.[1] ?? 0, ior = o.ior ?? 1.333, disp = o.dispersion ?? 0.006;
  const NR = R * K, ONE = 256, texel = tile / R, NC = disp > 0 ? 3 : 1;
  const U = { sun: uniform(new THREE.Vector3(...(o.sun ?? [0.3, 0.9, 0.2])).normalize()), level: uniform(o.level ?? 0), fade: uniform(o.fade ?? 15), origin: uniform(new THREE.Vector2(ox, oz)) };
  // the counts: one per texel, slice and colour (fixed point: each ray is ONE, shared between four texels)
  const counts = instancedArray(R * R * S * 3, 'uint').toAtomic();   // (three colours' room even with one)
  const tex = new THREE.Storage3DTexture(R, R, S);
  tex.type = THREE.HalfFloatType; tex.format = THREE.RGBAFormat;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.wrapR = THREE.ClampToEdgeWrapping; tex.magFilter = tex.minFilter = THREE.LinearFilter; tex.generateMipmaps = false;
  const depthArr = depths.map(d => float(d));
  const h = o.height;

  const clear = Fn(() => { atomicStore(counts.element(instanceIndex), uint(0)); })().compute(R * R * S * 3);
  // the surface's height on the rays' grid, once per update (each ray then reads its neighbours for the slope)
  const heights = instancedArray(NR * NR, 'float'), step = tile / NR;
  const sampleHeights = Fn(() => {
    const id = int(instanceIndex), ix = id.mod(NR), iz = id.div(NR);
    heights.element(id).assign(h(vec2(float(ix).add(0.5).mul(step), float(iz).add(0.5).mul(step)).add(U.origin)));
  })().compute(NR * NR);
  const hAt = (ix, iz) => heights.element(iz.mod(NR).add(NR).mod(NR).mul(NR).add(ix.mod(NR).add(NR).mod(NR)));
  const shoot = Fn(() => {
    const id = int(instanceIndex), ix = id.mod(NR), iz = id.div(NR);
    const xz = vec2(float(ix).add(0.5).mul(step), float(iz).add(0.5).mul(step)).add(U.origin).toVar();
    // the surface here: its height and its normal (central differences on the grid, which repeats over the tile)
    const y = hAt(ix, iz), gx = hAt(ix.add(1), iz).sub(hAt(ix.sub(1), iz)).div(2 * step), gz = hAt(ix, iz.add(1)).sub(hAt(ix, iz.sub(1))).div(2 * step);
    const n = normalize(vec3(gx.negate(), 1, gz.negate())), inc = U.sun.negate();
    for (let c = 0; c < NC; c++) {
      const eta = 1 / (ior + (NC === 3 ? (c - 1) * disp : 0)), T = refract(inc, n, eta);
      const down = max(T.y.negate(), 0.05);
      for (let s = 0; s < S; s++) {
        // where it lands at this depth (the surface's own height counted), in texels of the tile, wrapped
        const t = depthArr[s].add(y).div(down), land = xz.add(T.xz.mul(t)).sub(U.origin).div(texel).sub(0.5);
        const f = floor(land), w = land.sub(f), i0 = int(f.x).mod(R).add(R).mod(R), k0 = int(f.y).mod(R).add(R).mod(R), i1 = i0.add(1).mod(R), k1 = k0.add(1).mod(R);
        const base = (s * 3 + c) * R * R;
        // (three shares rounded, the fourth what is left of the ray, so no light is lost to rounding)
        const q = wt => uint(wt.mul(ONE).add(0.5)), a00 = q(float(1).sub(w.x).mul(float(1).sub(w.y))), a10 = q(w.x.mul(float(1).sub(w.y))), a01 = q(float(1).sub(w.x).mul(w.y));
        const a11 = uint(max(int(ONE).sub(int(a00)).sub(int(a10)).sub(int(a01)), 0));
        const put = (i, k, amt) => { atomicAdd(counts.element(int(base).add(k.mul(R)).add(i)), amt); };
        put(i0, k0, a00); put(i1, k0, a10); put(i0, k1, a01); put(i1, k1, a11);
      }
    }
  })().compute(NR * NR);
  // the counts as light (a texel that got its share of rays is 1), smoothed over the eight texels round it
  const load = (s, c, i, k) => { const v = uint(0).toVar(); v.assign(atomicLoad(counts.element(int((s * 3 + c) * R * R).add(k.mod(R).add(R).mod(R).mul(R)).add(i.mod(R).add(R).mod(R))))); return float(v); };
  const resolve = Fn(() => {
    const id = int(instanceIndex), i = id.mod(R), k = id.div(R).mod(R), s = id.div(R * R);
    const out = vec3(0).toVar();
    for (let sl = 0; sl < S; sl++) {
      If(s.equal(sl), () => {
        for (let c = 0; c < NC; c++) {
          let acc = float(0);
          for (const [a, b, wt] of [[0, 0, 4], [1, 0, 2], [-1, 0, 2], [0, 1, 2], [0, -1, 2], [1, 1, 1], [-1, 1, 1], [1, -1, 1], [-1, -1, 1]]) acc = acc.add(load(sl, c, i.add(a), k.add(b)).mul(wt));
          if (NC === 1) out.assign(vec3(acc.div(16 * ONE * K * K))); else if (c === 0) out.x.assign(acc.div(16 * ONE * K * K)); else if (c === 1) out.y.assign(acc.div(16 * ONE * K * K)); else out.z.assign(acc.div(16 * ONE * K * K));
        }
      });
    }
    textureStore(tex, uvec3(uint(i), uint(k), uint(s)), vec4(out, 1));
  })().compute(R * R * S);

  // the light at a world point: the slices either side of its depth, between them by depth; past the last, toward even light
  const node = p => {
    const depth = max(U.level.sub(p.y), 0), shift = method === 'jacobian' ? flatRun().mul(depth) : vec2(0), uv = p.xz.sub(shift).sub(U.origin).div(tile);
    // the slice coordinate: piecewise linear in the depth list
    let w = float(0);
    for (let s = 0; s + 1 < S; s++) w = w.add(clamp(depth.sub(depths[s]).div(depths[s + 1] - depths[s]), 0, 1));
    const r = w.add(0.5).div(S);
    const c = texture3D(tex, vec3(uv.x, uv.y, r), 0).rgb;
    // nearer the surface than the first slice the net is still forming; below the last it evens out
    const near = smoothstep(0, depths[0], depth), far = smoothstep(depths[S - 1], depths[S - 1] + 1, depth).mul(clamp(depth.sub(depths[S - 1]).div(U.fade), 0, 1));
    return mix(vec3(1), mix(c, vec3(1), far), near);
  };
  // ---- the Jacobian way: the bent rays' sideways run per metre down, s, on the grid (less the flat surface's, which only shifts
  // the whole pattern: node() puts that back), then for each slice and colour the area a texel's light spreads over
  const method = o.method ?? 'jacobian', brightest = o.brightest ?? 24;
  const flatRun = () => { const T0 = refract(U.sun.negate(), vec3(0, 1, 0), 1 / ior); return T0.xz.div(max(T0.y.negate(), 0.05)); };
  const runs = instancedArray(NR * NR, 'vec2');
  const slopes = Fn(() => {
    const id = int(instanceIndex), ix = id.mod(NR), iz = id.div(NR);
    const gx = hAt(ix.add(1), iz).sub(hAt(ix.sub(1), iz)).div(2 * step), gz = hAt(ix, iz.add(1)).sub(hAt(ix, iz.sub(1))).div(2 * step);
    const T = refract(U.sun.negate(), normalize(vec3(gx.negate(), 1, gz.negate())), 1 / ior);
    runs.element(id).assign(T.xz.div(max(T.y.negate(), 0.05)).sub(flatRun()));
  })().compute(NR * NR);
  const runAt = (ix, iz) => runs.element(iz.mod(NR).add(NR).mod(NR).mul(NR).add(ix.mod(NR).add(NR).mod(NR)));
  // the run anywhere on the tile (bilinear between rays, wrapping), q in rays
  const runQ = q => { const f = floor(q), t = q.sub(f), i = int(f.x), k = int(f.y); return mix(mix(runAt(i, k), runAt(i.add(1), k), t.x), mix(runAt(i, k.add(1)), runAt(i.add(1), k.add(1)), t.x), t.y); };
  const kOf = c => (NC === 3 ? (1 - 1 / (ior + (c - 1) * disp)) / (1 - 1 / ior) : 1);
  const iters = o.iterations ?? 2;
  const means = instancedArray(new Float32Array(S).fill(1), 'float'), rows = instancedArray(R * S, 'float');
  const rowSums = Fn(() => {
    const id = int(instanceIndex), k = id.mod(R), sl = id.div(R), sum = float(0).toVar();
    Loop(R, ({ i }) => { sum.addAssign(texture3D(tex, vec3(float(i).add(0.5).div(R), float(k).add(0.5).div(R), float(sl).add(0.5).div(S)), 0).y); });
    rows.element(id).assign(sum.mul(means.element(sl)));   // (undo the last scaling: the raw light)
  })().compute(R * S);
  const meanOf = Fn(() => {
    const sl = int(instanceIndex), sum = float(0).toVar();
    Loop(R, ({ i }) => { sum.addAssign(rows.element(sl.mul(R).add(i))); });
    means.element(sl).assign(sum.div(R * R));
  })().compute(S);
  const jacobian = Fn(() => {
    const id = int(instanceIndex), i = id.mod(R), k = id.div(R).mod(R), sl = id.div(R * R);
    // the texel where light lands, in rays; where on the surface it came from (x = x' - D s(x), solved a step or two from x'),
    // and the run's gradient there
    const land = vec2(float(i).add(0.5).mul(K).sub(0.5), float(k).add(0.5).mul(K).sub(0.5));
    const out = vec3(1).toVar();
    for (let s2 = 0; s2 < S; s2++) {
      If(sl.equal(s2), () => {
        const comp = [];
        for (let c = 0; c < 3; c++) {
          const D = depths[s2] * kOf(NC === 3 ? c : 1), Dq = D / step;
          const src = land.toVar();
          for (let it = 0; it < iters; it++) src.assign(land.sub(runQ(src).mul(Dq)));
          const gx = runQ(src.add(vec2(1, 0))).sub(runQ(src.sub(vec2(1, 0)))).div(2 * step), gz = runQ(src.add(vec2(0, 1))).sub(runQ(src.sub(vec2(0, 1)))).div(2 * step);
          const det = float(1).add(gx.x.mul(D)).mul(float(1).add(gz.y.mul(D))).sub(gz.x.mul(gx.y).mul(D * D));
          comp.push(min(float(1).div(max(det.abs(), 1 / brightest)), brightest));
        }
        // (past a focus the nearest source's light is not all the light there is: each slice is scaled to keep the light's
        // total, by its mean on the last update)
        out.assign(vec3(comp[0], comp[1], comp[2]).div(max(means.element(s2), 0.05)));
      });
    }
    textureStore(tex, uvec3(uint(i), uint(k), uint(sl)), vec4(out, 1));
  })().compute(R * R * S);

  return {
    U, texture: tex, depths, tile, res: R, method,
    update() { renderer.compute(method === 'jacobian' ? [sampleHeights, slopes, jacobian, rowSums, meanOf] : [clear, sampleHeights, shoot, resolve]); },
    node,
    // for tests: each slice's three colours (r, g, b interleaved per texel): the counts (splat, before smoothing) or the
    // Jacobian's light (read back through a buffer)
    async readback() {
      if (method === 'jacobian') {
        const buf = instancedArray(R * R * S, 'vec4');
        const copy = Fn(() => { const id = int(instanceIndex), i = id.mod(R), k = id.div(R).mod(R), sl = id.div(R * R); buf.element(id).assign(texture3D(tex, vec3(float(i).add(0.5).div(R), float(k).add(0.5).div(R), float(sl).add(0.5).div(S)), 0)); })().compute(R * R * S);
        renderer.compute(copy);
        const raw = new Float32Array(await renderer.getArrayBufferAsync(buf.value));
        return { slices: depths.map((_, s3) => { const a = new Float32Array(R * R * 3); for (let q = 0; q < R * R; q++) for (let c = 0; c < 3; c++) a[q * 3 + c] = raw[(s3 * R * R + q) * 4 + c]; return a; }) };
      }
      const raw = new Uint32Array(await renderer.getArrayBufferAsync(counts.value));
      const slices = depths.map((_, s) => { const a = new Float32Array(R * R * 3); for (let c = 0; c < 3; c++) for (let q = 0; q < R * R; q++) a[q * 3 + c] = raw[(s * 3 + Math.min(c, NC - 1)) * R * R + q] / (ONE * K * K); return a; });
      return { slices };
    },
  };
}

