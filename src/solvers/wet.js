// Wetness on the GPU: where water has touched, over a box (3D: the stone round a waterfall, a cliff, a wall) or over a height
// field (2D: ground, a path, a beach). Anything can wet it from its own compute pass (falling drops striking stone, spray in
// the air, a wave's run-up): touch(p, amount) adds to the cell at world point p with an atomic add. Each step the touches are
// taken up, wetness creeps a little into the neighbouring cells (splash and capillary creep), dries by e every `dry` seconds,
// and cells under a water level stay wet. With `rime`, wetness freezes in the cold (and thaws when it warms). Materials read
// it with wetAt(p) (a TSL node, trilinear, fading to nothing at the edges of the grid) or straight from the texture.
//
// createWet(renderer, {
//   dims: [n0, n1, n2] (a box of cells) or [nx, nz] (a height field: one layer of cells over x and z),
//   dx (m, the cell size), origin (world corner of the grid: [x, y, z] for a box, [x, z] for a height field),
//   axes: the grid's axes as unit world vectors (a box: [[ax, ay, az], [bx, by, bz], [cx, cy, cz]], default x, y, z; the third
//         one is "up" for levels. A height field: [[ax, az], [bx, bz]] in the ground plane, default x, z). A box turned round
//         the vertical (a waterfall's own frame) is [[dx, 0, dz], [-dz, 0, dx], [0, 1, 0]].
//   dry: 45 (s: wetness falls by e every dry seconds; Infinity never dries),
//   reach: 0 (m: wetness creeps out of a wet cell into its neighbours, falling by e every reach metres; 0 is off),
//   gain: 1 (a dry cell touched by a total of 1 in one step becomes fully wet: w += min(touches * gain, 1) * (1 - w)),
//   levels: Float32Array, one water level (world y) per column of cells (n0 * n1 for a box; one per cell for a height
//           field), -1e9 where there is no water; or level: (p) => TSL, the level at a world point. Cells whose centre lies
//           below level + margin (default 0.03 m) are held wet. A height field needs ground (Float32Array, one height per
//           cell) for that.
//   rime: { freeze: 120 (s to freeze most of the water at full cold), melt: 60 (s to thaw by e), wet: [0.3, 0.9] (how wet a
//          cell must be to freeze) }: ice grows in wet cells while U.cold (0..1) is above 0, and thaws while it is below 1.
// })
// -> { touch(p, amount), step(dt), wetAt(p), rimeAt(p), texture (r wet, g ice), U: { cold, rain, ... }, readback(), clear(),
//      cellOf(x, y, z), dims, count }
// U.rain (per second) wets every cell evenly while it rains (a height field in the open; a box under the sky).
import * as THREE from 'three/webgpu';
import {
  Fn, If, float, int, uint, ivec2, ivec3, vec2, vec3, vec4, instancedArray, instanceIndex, uniform, clamp, floor, max, min, exp, dot,
  smoothstep, texture, texture3D, textureStore, atomicAdd, atomicLoad, atomicStore,
} from 'three/tsl';

const FIX = 1024;   // touches are added up in fixed point (atomics are integers): 1/1024 of a touch is the smallest step

export function createWet(renderer, o) {
  const box = o.dims.length === 3;
  if (!box && o.dims.length !== 2) throw new Error('createWet: dims must be [n0, n1, n2] (a box) or [nx, nz] (a height field)');
  const [n0, n1, n2] = box ? o.dims : [o.dims[0], o.dims[1], 1];
  const N = n0 * n1 * n2, dx = o.dx;
  if (!(dx > 0) || !(N > 0)) throw new Error('createWet: needs dx > 0 and at least one cell');
  const norm = v => { const l = Math.hypot(...v) || 1; return v.map(q => q / l); };
  const ax = box ? (o.axes ?? [[1, 0, 0], [0, 1, 0], [0, 0, 1]]).map(norm) : (o.axes ?? [[1, 0], [0, 1]]).map(norm);
  const org = o.origin ?? (box ? [0, 0, 0] : [0, 0]);
  const U = {
    dt: uniform(1 / 60), dryRate: uniform(Number.isFinite(o.dry ?? 45) ? 1 / (o.dry ?? 45) : 0), keep: uniform(o.reach > 0 ? Math.exp(-dx / o.reach) : 0),
    gain: uniform(o.gain ?? 1), margin: uniform(o.margin ?? 0.03), rain: uniform(0), cold: uniform(0),
    freezeRate: uniform(1 / (o.rime?.freeze ?? 120)), meltRate: uniform(1 / (o.rime?.melt ?? 60)),
  };
  const rimeWet = o.rime?.wet ?? [0.3, 0.9];
  const HIT = instancedArray(new Uint32Array(N), 'uint').toAtomic();
  const W = [instancedArray(new Float32Array(N * 2), 'vec2'), instancedArray(new Float32Array(N * 2), 'vec2')];   // (wet, ice), ping and pong
  const tex = box ? new THREE.Storage3DTexture(n0, n1, n2) : new THREE.StorageTexture(n0, n1);
  Object.assign(tex, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping, wrapR: THREE.ClampToEdgeWrapping });
  const levelsBuf = o.levels ? instancedArray(Float32Array.from(o.levels), 'float').toReadOnly() : null;
  const groundBuf = !box && o.ground ? instancedArray(Float32Array.from(o.ground), 'float').toReadOnly() : null;
  if (o.levels && o.levels.length !== n0 * n1) throw new Error(`createWet: levels needs ${n0 * n1} values (one per column), got ${o.levels.length}`);
  if (!box && (o.levels || o.level) && !o.ground) throw new Error('createWet: a height field needs ground (one height per cell) to hold cells under a level');

  // world point -> grid coordinates in cells (fractional; cell i spans [i, i + 1))
  const O = box ? vec3(...org) : vec2(...org), A = ax.map(a => box ? vec3(...a) : vec2(...a));
  const gridOf = p => { const q = box ? p.sub(O) : p.xz.sub(O); return box ? vec3(dot(q, A[0]), dot(q, A[1]), dot(q, A[2])).div(dx) : vec2(dot(q, A[0]), dot(q, A[1])).div(dx); };
  const indexOf = (i, j, k) => k.mul(n1).add(j).mul(n0).add(i);

  /** In a compute pass: wet the cell at world point p by amount (1 makes a dry cell wet at gain 1). Outside the grid: nothing. */
  function touch(p, amount = 1) {
    const g = gridOf(p), c = floor(g);
    const inside = box ? c.x.greaterThanEqual(0).and(c.x.lessThan(n0)).and(c.y.greaterThanEqual(0)).and(c.y.lessThan(n1)).and(c.z.greaterThanEqual(0)).and(c.z.lessThan(n2))
      : c.x.greaterThanEqual(0).and(c.x.lessThan(n0)).and(c.y.greaterThanEqual(0)).and(c.y.lessThan(n1));
    If(inside, () => {
      const k = box ? indexOf(int(c.x), int(c.y), int(c.z)) : int(c.y).mul(n0).add(int(c.x));
      atomicAdd(HIT.element(k), uint(float(amount).mul(FIX).add(0.5)));
    });
  }

  // the centre of cell (i, j, k) in the world, for levels
  const centreOf = (i, j, k) => {
    const s = vec3(float(i).add(0.5), float(j).add(0.5), float(k).add(0.5)).mul(dx);
    if (box) return O.add(A[0].mul(s.x)).add(A[1].mul(s.y)).add(A[2].mul(s.z));
    const xz = O.add(A[0].mul(s.x)).add(A[1].mul(s.y));
    return vec3(xz.x, groundBuf.element(j.mul(n0).add(i)), xz.y);
  };
  const stepPass = (src, dst) => Fn(() => {
    const i = int(instanceIndex), x = i.mod(n0), y = i.div(n0).mod(n1), z = i.div(n0 * n1);
    const hits = float(atomicLoad(HIT.element(i))).div(FIX).toVar();
    atomicStore(HIT.element(i), uint(0));
    const me = src.element(i), w = me.x.toVar(), ice = me.y.toVar();
    if (o.reach > 0) {
      // creep: a cell is at least as wet as its wettest neighbour, less a share for the distance (edges: itself)
      const at = (X, Y, Z) => src.element(indexOf(clamp(X, 0, n0 - 1), clamp(Y, 0, n1 - 1), clamp(Z, 0, n2 - 1))).x;
      let near = max(max(at(x.sub(1), y, z), at(x.add(1), y, z)), max(at(x, y.sub(1), z), at(x, y.add(1), z)));
      if (box && n2 > 1) near = max(near, max(at(x, y, z.sub(1)), at(x, y, z.add(1))));
      w.assign(max(w, near.mul(U.keep)));
    }
    w.addAssign(min(hits.mul(U.gain), 1.0).mul(float(1).sub(w)));
    w.addAssign(min(U.rain.mul(U.dt), 1.0).mul(float(1).sub(w)));
    w.mulAssign(exp(U.dt.mul(U.dryRate).negate()));
    // held wet under the water
    if (levelsBuf || o.level) {
      const lvl = levelsBuf ? levelsBuf.element(y.mul(n0).add(x)) : o.level(centreOf(x, y, z));
      const h = box ? centreOf(x, y, z).y : groundBuf.element(i);
      If(h.lessThan(lvl.add(U.margin)), () => { w.assign(1.0); });
    }
    if (o.rime) {
      // ice grows in wet cells in the cold and thaws in the warm (both exponential, so it never overshoots 0..1)
      const wetEnough = smoothstep(rimeWet[0], rimeWet[1], w);
      ice.assign(float(1).sub(float(1).sub(ice).mul(exp(U.dt.mul(U.cold).mul(wetEnough).mul(U.freezeRate).negate()))));
      ice.mulAssign(exp(U.dt.mul(float(1).sub(U.cold)).mul(U.meltRate).negate()));
    }
    dst.element(i).assign(vec2(w, ice));
    if (box) textureStore(tex, ivec3(x, y, z), vec4(w, ice, 0, 1));
    else textureStore(tex, ivec2(x, y), vec4(w, ice, 0, 1));
  })().compute(N);
  const passes = [stepPass(W[0], W[1]), stepPass(W[1], W[0])];
  let cur = 0;

  // trilinear (bilinear) from the texture, fading to nothing over the outermost cell and a half
  const sample = (p, ch) => {
    const g = gridOf(p), n = box ? vec3(n0, n1, n2) : vec2(n0, n1), e = min(g, n.sub(g));
    const edge = box ? smoothstep(0.0, 1.5, min(e.x, min(e.y, box && n2 > 1 ? e.z : float(9)))) : smoothstep(0.0, 1.5, min(e.x, e.y));
    const v = box ? texture3D(tex, g.div(n), float(0)) : texture(tex, g.div(n)).level(0);
    return v[ch].mul(edge);
  };
  /** TSL: how wet the grid is at world point p, 0..1 (0 outside it). */
  const wetAt = p => sample(p, 'x');
  /** TSL: how much ice (rime) is at world point p, 0..1. */
  const rimeAt = p => sample(p, 'y');
  /** Index of the cell holding world point (x, y, z), or -1 outside the grid. */
  function cellOf(x, y, z) {
    const q = box ? [x - org[0], y - org[1], z - org[2]] : [x - org[0], z - org[1]];
    const g = ax.map(a => Math.floor(a.reduce((s, c, k) => s + c * q[k], 0) / dx));
    if (g[0] < 0 || g[1] < 0 || g[0] >= n0 || g[1] >= n1 || (box && (g[2] < 0 || g[2] >= n2))) return -1;
    return box ? (g[2] * n1 + g[1]) * n0 + g[0] : g[1] * n0 + g[0];
  }
  return {
    touch, wetAt, rimeAt, cellOf, texture: tex, U, dims: box ? [n0, n1, n2] : [n0, n1], count: N, dx, axes: ax, origin: org,
    get buffer() { return W[cur]; }, hits: HIT,
    /** Take up the touches since the last step, creep, dry, hold under the water, freeze or thaw. */
    step(dt) { U.dt.value = dt; renderer.compute(passes[cur]); cur = 1 - cur; },
    /** Everything dry again. */
    clear() { for (const b of W) { b.value.array.fill(0); b.value.needsUpdate = true; } },
    /** The grid read back: wet and ice per cell (index (k * n1 + j) * n0 + i), and at(x, y, z) for the nearest cell's. */
    async readback() {
      let a; try { a = new Float32Array(await renderer.getArrayBufferAsync(W[cur].value)); } catch { a = new Float32Array(N * 2); }
      const wet = new Float32Array(N), ice = new Float32Array(N);
      for (let i = 0; i < N; i++) { wet[i] = a[i * 2]; ice[i] = a[i * 2 + 1]; }
      return { wet, ice, at: (x, y, z) => { const k = cellOf(x, y, z); return k < 0 ? 0 : wet[k]; } };
    },
  };
}
