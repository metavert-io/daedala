// Patterns by reaction and diffusion (Gray and Scott 1984; Pearson 1993): two chemicals spread at different rates; v feeds on
// u (u + 2v -> 3v), u is fed in and v taken away. From a few seeds the pair settles into Turing patterns set by the feed and
// kill rates: mazes (a brain coral's grooves), spots (a leopard's, a pufferfish's), worms and stripes (fish markings), holes,
// dividing cells. On a texture that repeats (each texel's neighbours wrap round) or on a mesh's vertices (neighbours by its
// edges, weighted by length, so the pattern lies on the surface). Written in three.js TSL: headless in Daedala's pattern op,
// live in a page if wanted.
//
// createPattern(renderer, { width, height (a texture) | mesh: { count, offsets: Uint32Array (count + 1), neighbours:
// Uint32Array, weights: Float32Array }, feed, kill, du, dv, dt, init: Float32Array (u, v per cell), stretch: [x, y, z, k]
// (texture: diffusion k times faster along the direction's xy; mesh: along xyz, needs positions) , positions })
// -> { step(n), readback() -> { u, v }, buffer, count, U }
import { Fn, Loop, float, int, uint, vec2, instancedArray, instanceIndex, uniform, clamp, max, abs, dot, normalize, length } from 'three/tsl';

export const PRESETS = {
  maze: { feed: 0.029, kill: 0.057 },     // brain coral, labyrinths
  coral: { feed: 0.0545, kill: 0.062 },   // branching growth that fills in
  spots: { feed: 0.035, kill: 0.065 },    // spots
  mitosis: { feed: 0.0367, kill: 0.0649 },
  worms: { feed: 0.046, kill: 0.063 },    // stripes and worms
  holes: { feed: 0.039, kill: 0.058 },
  waves: { feed: 0.014, kill: 0.054 },    // moving fronts
};

export function createPattern(renderer, o) {
  const mesh = o.mesh ?? null, W = o.width ?? 256, H = o.height ?? W, N = mesh ? mesh.count : W * H;
  const init = o.init ?? (() => { const a = new Float32Array(N * 2); for (let i = 0; i < N; i++) a[i * 2] = 1; return a; })();
  if (init.length !== N * 2) throw new Error(`createPattern: init must hold u and v for ${N} cells`);
  const A = instancedArray(Float32Array.from(init), 'vec2'), B = instancedArray(N, 'vec2');
  const U = { feed: uniform(o.feed ?? 0.0545), kill: uniform(o.kill ?? 0.062), du: uniform(o.du ?? 1), dv: uniform(o.dv ?? 0.5), dt: uniform(o.dt ?? 1) };
  const st = o.stretch ?? [1, 0, 0, 1];
  // the Laplacian of the pair at cell i, read from src
  let lap;
  if (mesh) {
    const off = instancedArray(Uint32Array.from(mesh.offsets), 'uint').toReadOnly(), nb = instancedArray(Uint32Array.from(mesh.neighbours), 'uint').toReadOnly(), wt = instancedArray(Float32Array.from(mesh.weights), 'float').toReadOnly();
    lap = (src, i) => {
      const a = off.element(i), b = off.element(i.add(1)), sum = vec2(0).toVar(), ws = float(0).toVar(), me = src.element(i);
      Loop({ start: a, end: b, type: 'uint', condition: '<', name: 'q' }, ({ q }) => { const w = wt.element(q); sum.addAssign(src.element(nb.element(q)).sub(me).mul(w)); ws.addAssign(w); });
      return sum.div(max(ws, 1e-9)).mul(0.6);   // (an average's difference can reach -2 on a mesh: scaled to stay stable)
    };
  } else {
    // Sims' nine-point stencil (0.2 across, 0.05 diagonally, -1 in the middle), wrapping round; with a stretch, the four
    // across weighed by how they line up with it
    const dir = normalize(vec2(st[0], st[1]).add(vec2(1e-6, 0))), k = float(st[3]);
    const at = (src, x, y) => src.element(y.add(H).mod(H).mul(W).add(x.add(W).mod(W)));
    lap = (src, i) => {
      const x = int(i).mod(W), y = int(i).div(W), me = src.element(i);
      const wx = float(0.2).mul(abs(dot(dir, vec2(1, 0))).mul(k.sub(1)).add(1)), wy = float(0.2).mul(abs(dot(dir, vec2(0, 1))).mul(k.sub(1)).add(1)), tot = wx.add(wy).mul(2).add(0.2);
      const s = at(src, x.add(1), y).add(at(src, x.sub(1), y)).sub(me.mul(2)).mul(wx).add(at(src, x, y.add(1)).add(at(src, x, y.sub(1))).sub(me.mul(2)).mul(wy))
        .add(at(src, x.add(1), y.add(1)).add(at(src, x.sub(1), y.add(1))).add(at(src, x.add(1), y.sub(1))).add(at(src, x.sub(1), y.sub(1))).sub(me.mul(4)).mul(0.05));
      return s.div(tot);
    };
  }
  const react = (src, dst) => Fn(() => {
    const i = int(instanceIndex), c = src.element(i), L = lap(src, i), u = c.x, v = c.y, uvv = u.mul(v).mul(v);
    const du = U.du.mul(L.x).sub(uvv).add(U.feed.mul(float(1).sub(u))), dv = U.dv.mul(L.y).add(uvv).sub(U.feed.add(U.kill).mul(v));
    dst.element(i).assign(clamp(c.add(vec2(du, dv).mul(U.dt)), 0, 1));
  })().compute(N);
  const ab = react(A, B), ba = react(B, A);
  return {
    count: N, U, buffer: A,
    step(n = 1) { const passes = []; for (let k = 0; k < Math.ceil(n / 2); k++) passes.push(ab, ba); renderer.compute(passes); },
    async readback() { const r = new Float32Array(await renderer.getArrayBufferAsync(A.value)), u = new Float32Array(N), v = new Float32Array(N); for (let i = 0; i < N; i++) { u[i] = r[i * 2]; v[i] = r[i * 2 + 1]; } return { u, v }; },
  };
}

// a mesh's neighbours for the pattern: each point's edge-sharing points, weighted by 1 / length^2 (so it spreads per metre)
export function meshNeighbours(P, polys) {
  const n = P.length / 3, adj = Array.from({ length: n }, () => new Map());
  for (const poly of polys) for (let k = 0; k < poly.length; k++) {
    const a = poly[k], b = poly[(k + 1) % poly.length]; if (a === b) continue;
    const d2 = (P[a * 3] - P[b * 3]) ** 2 + (P[a * 3 + 1] - P[b * 3 + 1]) ** 2 + (P[a * 3 + 2] - P[b * 3 + 2]) ** 2, w = 1 / Math.max(d2, 1e-12);
    adj[a].set(b, w); adj[b].set(a, w);
  }
  const offsets = new Uint32Array(n + 1), nb = [], wt = [];
  for (let i = 0; i < n; i++) { offsets[i] = nb.length; for (const [j, w] of adj[i]) { nb.push(j); wt.push(w); } }
  offsets[n] = nb.length;
  return { count: n, offsets, neighbours: Uint32Array.from(nb), weights: Float32Array.from(wt) };
}
