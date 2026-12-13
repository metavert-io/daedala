// Your first Daedala scene: hills with a pond dug into them, boulders scattered over the slopes, a vine creeping over
// whatever lies under it, and a ripple on the pond computed on the GPU.
//
// Each stage is a function that adds nodes to the graph g (g.<op>(name, inputs, settings)) and returns them; g.once makes
// it safe to call a stage twice (the bake builds on these). The default export at the bottom is the scene itself: what
// `daedala test` checks and `daedala render` draws.
//
//   daedala test scenes/hello.ts                          run its checks (the g.assert lines)
//   daedala render scenes/hello.ts scene --view persp     a picture of it (scenes/out/)
//   daedala inspect scenes/hello.ts rocks                 counts, bounds and attributes of any node
//   daedala params set rocks=120                          change a param, then bake again
import { graph } from 'daedala';

// The pond: where it is, how big, how deep, and its water level (metres; y is up). Code ops get these through `params`:
// the cache key holds an op's settings, not values its function captures from outside.
export const POND = { x: 3.5, z: -3.5, radius: 2.6, depth: 0.45, level: -0.35 };
// The ripple: rings 2 pi / k metres apart, amplitude / (r + 1) metres high at r metres from the middle.
export const RIPPLE = { k: 4.0, amplitude: 0.08 };

// ---------------------------------------------------------------- the ground: hills, a pond dug into them, colours
export function buildGround(g) {
  return g.once('ground', () => {
    const seed = g.param('seed', { type: 'int', default: 3, min: 0, max: 999, doc: 'The hills\' noise and the rocks\' places and shapes.' });
    const height = g.param('hills', { type: 'number', default: 1.6, min: 0, max: 3, step: 0.1, doc: 'How high the hills roll, m.' });
    const flat = g.grid('flat', { size: [24, 24], rows: 160, cols: 160 });
    const rough = g.noise('rough', flat, { amplitude: height, frequency: 0.09, octaves: 5, seed });
    // ease the hills down to y = 0 over the last 3.5 m to the border, where the page's meadow carries on
    const hills = g.wrangle('hills', rough, {
      reads: ['P'], writes: { P: 'f32x3' },
      code: ({ n, P, smooth }) => { for (let i = 0; i < n; i++) P[i * 3 + 1] *= 1 - smooth(8.5, 12, Math.max(Math.abs(P[i * 3]), Math.abs(P[i * 3 + 2]))); },
    });
    // Dig the pond: a round bowl below the water level inside a bank a few centimetres above it (low ground there is
    // raised, so the water is held all round), easing back into the hills further out. detail.pond is for the checks.
    const dug = g.wrangle('pond_dug', hills, {
      reads: ['P'], writes: { P: 'f32x3' }, params: POND,
      code: ({ n, P, params: p, smooth, lerp, detail }) => {
        const R = p.radius, bank = p.level + 0.04, cell = 24 / 160;
        let volume = 0, freeboard = Infinity;
        for (let i = 0; i < n; i++) {
          const r = Math.hypot(P[i * 3] - p.x, P[i * 3 + 2] - p.z), y = P[i * 3 + 1];
          if (r < R) {                                                       // the bowl
            P[i * 3 + 1] = bank - (p.depth + 0.04) * (1 - (r / R) ** 2);
            volume += Math.max(0, p.level - P[i * 3 + 1]) * cell * cell;
          } else if (r < 1.6 * R) {                                          // the bank
            P[i * 3 + 1] = lerp(bank, Math.max(y, bank), smooth(R, 1.6 * R, r));
            freeboard = Math.min(freeboard, P[i * 3 + 1] - p.level);
          } else if (r < 2.2 * R) {                                          // back into the hills
            P[i * 3 + 1] = lerp(Math.max(y, bank), y, smooth(1.6 * R, 2.2 * R, r));
          }
        }
        // a paraboloid's volume below the water: pi r0^2 D / 2 (r0 the water's edge, D the depth in the middle)
        const D = p.depth, r0 = R * Math.sqrt(1 - 0.04 / (p.depth + 0.04));
        detail.pond = { ...p, volume, expected: Math.PI * r0 * r0 * D / 2, freeboard };
      },
    });
    const shaped = g.normal('shaped', dug);
    // Colour (Cd, linear RGB) by what the ground is: grass on gentle slopes (drier on the tops), earth where it is steep,
    // mud round the water. `rocky` (0..1) says where boulders may lie: none by the pond, more on the slopes.
    return g.wrangle('terrain', shaped, {
      reads: ['P', 'N'], writes: { Cd: 'f32x3', rocky: 'f32' }, params: POND, seed,
      code: ({ n, P, N, Cd, rocky, params: p, fbm, smooth, lerp }) => {
        for (let i = 0; i < n; i++) {
          const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2], steep = 1 - N[i * 3 + 1];
          const r = Math.hypot(x - p.x, z - p.z), shore = 1 - smooth(p.radius * 0.95, p.radius * 1.45, r);
          const patch = fbm(x * 0.35, 0, z * 0.35), dry = smooth(-0.4, 0.8, y + patch * 1.4);      // fbm is about -0.5..0.5
          const grass = [lerp(0.075, 0.19, dry), lerp(0.14, 0.175, dry), lerp(0.03, 0.05, dry)];
          const earth = [0.19, 0.12, 0.065], mud = [0.1, 0.085, 0.06];
          const e = smooth(0.05, 0.2, steep + patch * 0.12);
          for (let c = 0; c < 3; c++) Cd[i * 3 + c] = lerp(lerp(grass[c], earth[c], e), mud[c], shore);
          rocky[i] = smooth(p.radius * 1.3, p.radius * 1.9, r) * (0.2 + smooth(0.02, 0.15, steep));
        }
      },
    });
  });
}

// ---------------------------------------------------------------- boulders: one sphere, copied, varied and made lumpy
export function buildRocks(g) {
  return g.once('rocks', () => {
    const ground = buildGround(g);
    const count = g.param('rocks', { type: 'int', default: 70, min: 0, max: 400, doc: 'How many boulders.' });
    const seed = g.param('seed', { type: 'int', default: 3, min: 0, max: 999, doc: 'The hills\' noise and the rocks\' places and shapes.' });
    const ball = g.sphere('ball', { radius: 0.35, rows: 14, cols: 20 });
    // where they lie, weighted by the ground's `rocky`; each gets a size (pscale), a squash (scale) and a turn (orient)
    const spots = g.scatter('rock_spots', ground, { count, seed, densityAttrib: 'rocky' });
    const varied = g.wrangle('rock_sizes', spots, {
      reads: ['P'], writes: { P: 'f32x3', pscale: 'f32', size: 'f32', top: 'f32', scale: 'f32x3', orient: 'f32x4' }, seed,
      code: ({ n, P, pscale, size, top, scale, orient, rand, quat }) => {
        for (let i = 0; i < n; i++) {
          pscale[i] = size[i] = 0.45 + rand(i * 4) ** 3 * 2.4;                // mostly small, a few large (size rides on the copies)
          scale.set([1 + rand(i * 4 + 1) * 0.4, 0.55 + rand(i * 4 + 2) * 0.35, 1], i * 3);
          orient.set(quat.axis(0, 1, 0, rand(i * 4 + 3) * Math.PI * 2), i * 4);
          P[i * 3 + 1] -= 0.08 * pscale[i];                                    // set a little into the ground
          top[i] = P[i * 3 + 1] + (0.12 + rand(i * 4 + 5) * 0.1) * pscale[i];   // where its top is worn flat (y)
        }
      },
    });
    const placed = g.copytopoints('placed', [ball, varied], { align: 'orient' });
    // Lumps along the normal, in proportion to each boulder's size (its radius is 0.35 x size) and different for each (copynum
    // shifts the noise): broad swells, flatter faces cut in where a second noise is low, a finer grain; then the top worn
    // down toward flat (size and top ride on the copies from the points they were copied to).
    const lumpy = g.wrangle('lumpy', g.normal('placed_normals', placed), {
      reads: ['P', 'N', 'size', 'top', 'copynum'], writes: { P: 'f32x3' }, seed,
      code: ({ n, P, N, size, top, copynum, fbm, smooth }) => {
        for (let i = 0; i < n; i++) {
          const s = size[i], o = copynum[i] * 7.31, x = P[i * 3] / s + o, y = P[i * 3 + 1] / s, z = P[i * 3 + 2] / s - o;
          const swell = fbm(x * 2.2, y * 2.2, z * 2.2), faces = Math.min(0, fbm(x * 4.5 + 3, y * 4.5, z * 4.5) + 0.08), grain = fbm(x * 14, y * 14, z * 14);
          const d = (swell * 0.36 + faces * 0.45 + grain * 0.06) * 0.35 * s;
          for (let c = 0; c < 3; c++) P[i * 3 + c] += N[i * 3 + c] * d;
          const over = P[i * 3 + 1] - top[i];
          if (over > 0) P[i * 3 + 1] = top[i] + over * 0.25 * (1 + fbm(x * 6, 0, z * 6));
        }
      },
    });
    const shaded = g.normal('rocks_shaded', lumpy);
    // grey-brown stone, each boulder its own tint, a little green on top where moss would hold
    return g.wrangle('rocks', shaded, {
      reads: ['P', 'N', 'copynum'], writes: { Cd: 'f32x3' }, seed,
      code: ({ n, P, N, copynum, Cd, randf, fbm, smooth }) => {
        for (let i = 0; i < n; i++) {
          const t = randf(copynum[i]) * 0.08, f = fbm(P[i * 3] * 3, P[i * 3 + 1] * 3, P[i * 3 + 2] * 3), up = N[i * 3 + 1];
          const base = 0.2 + t + f * 0.12, moss = smooth(0.55, 0.9, up) * smooth(-0.05, 0.12, f) * 0.6;
          Cd.set([base * (1.05 - moss * 0.5), base * (0.98 + moss * 0.25), base * (0.9 - moss * 0.5)], i * 3);
        }
      },
    });
  });
}

// ---------------------------------------------------------------- a vine: a curve laid over the ground and the rocks
export function buildVine(g) {
  return g.once('vine', () => {
    const ground = buildGround(g), rocks = buildRocks(g);
    const path = g.line('vine_path', { points: [[-9, 0, 4.5], [-6, 0, 2.2], [-3, 0, 3.4], [-0.6, 0, 1.6], [0.6, 0, -0.4], [2.4, 0, 0.6], [4.8, 0, 2.2], [7.5, 0, 1.0]] });
    const curve = g.resample('vine_curve', path, { length: 0.08, shape: 'interpolate' });
    // Drape it: a ray straight down from above each point finds what is under it (input 1: the ground and the rocks
    // together), then the heights are eased so it arches over the rocks instead of dropping into every gap. The radius
    // tapers toward the tip (sweep reads it).
    const draped = g.wrangle('vine_draped', [curve, g.merge('under_vine', [ground, rocks])], {
      reads: ['P'], writes: { P: 'f32x3', radius: 'f32', along: 'f32' },
      code: ({ n, P, radius, along, input, noise }) => {
        const top = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          const u = i / (n - 1);
          along[i] = u;
          radius[i] = 0.045 * (1 - 0.6 * u) * (0.85 + 0.3 * noise(u * 40, 0, 0));
          const hit = input(1).intersect(P[i * 3], 20, P[i * 3 + 2], 0, -40, 0);   // from y = 20 down to y = -20
          top[i] = (hit ? hit.y : 0) + radius[i] * 0.8;
        }
        const y = Float32Array.from(top);
        for (let pass = 0; pass < 12; pass++) for (let i = 1; i < n - 1; i++) y[i] = Math.max(top[i], (y[i - 1] + y[i] * 2 + y[i + 1]) / 4);
        for (let i = 0; i < n; i++) P[i * 3 + 1] = y[i];
      },
    });
    const stem = g.sweep('vine_stem', draped, { divisions: 10 });
    // leaves: a flattened sphere copied every 7 cm along the curve, alternating sides, tilted up, smaller toward the tip
    // a leaf: a flattened sphere drawn out to a point, folded a little along its midrib, on a short stalk out along +x
    const blank = g.transform('leaf_blank', g.sphere('leaf_ball', { radius: 1, rows: 8, cols: 14 }), { scale: [0.5, 0.06, 0.32], translate: [0.5, 0, 0] });
    const leaf = g.normal('leaf', g.wrangle('leaf_shape', blank, {
      reads: ['P'], writes: { P: 'f32x3' },
      code: ({ n, P }) => {
        for (let i = 0; i < n; i++) {
          const u = P[i * 3];                                                   // 0 at the stalk, 1 at the tip
          P[i * 3 + 2] *= Math.pow(Math.sin(Math.PI * Math.min(Math.max(u, 0), 1) ** 0.75), 0.9) * 1.15;
          P[i * 3 + 1] += Math.abs(P[i * 3 + 2]) * 0.35 - u * u * 0.06;
          for (let c = 0; c < 3; c++) P[i * 3 + c] = P[i * 3 + c] * 0.13 + (c === 0 ? 0.03 : 0);
        }
      },
    }));
    const turned = g.wrangle('leaf_turns', g.resample('leaf_nodes', draped, { length: 0.07 }), {
      reads: ['P', 'along'], writes: { orient: 'f32x4', pscale: 'f32' }, seed: 9,
      code: ({ n, P, along, orient, pscale, rand, quat }) => {
        for (let i = 0; i < n; i++) {
          const a = Math.min(i + 1, n - 1) * 3, b = Math.max(i - 1, 0) * 3;
          const heading = Math.atan2(-(P[a + 2] - P[b + 2]), P[a] - P[b]), side = i % 2 ? Math.PI / 2 : -Math.PI / 2;
          const yaw = quat.axis(0, 1, 0, heading + side + (rand(i) - 0.5) * 0.8), lift = quat.axis(0, 0, 1, 0.25 + rand(i + 99) * 0.5);
          orient.set(quat.mul(yaw, lift), i * 4);
          pscale[i] = (1.6 - 0.7 * along[i]) * (0.7 + rand(i + 7) * 0.6);
        }
      },
    });
    const leaves = g.copytopoints('leaves', [leaf, turned], { align: 'orient', targetAttribs: ['along'] });
    const stemC = g.wrangle('stem_colour', stem, { writes: { Cd: 'f32x3' }, code: ({ n, Cd }) => { for (let i = 0; i < n; i++) Cd.set([0.1, 0.07, 0.035], i * 3); } });
    const leafC = g.wrangle('leaf_colour', leaves, {
      reads: ['copynum', 'along'], writes: { Cd: 'f32x3' }, seed: 4,
      code: ({ n, copynum, along, Cd, randf }) => {
        for (let i = 0; i < n; i++) { const t = randf(copynum[i]), young = along[i] * 0.6; Cd.set([0.04 + 0.05 * young + t * 0.02, 0.14 + 0.08 * young + t * 0.05, 0.025], i * 3); }
      },
    });
    return g.merge('vine', [stemC, leafC]);
  });
}

// ---------------------------------------------------------------- the pond's surface and its ripple, on the GPU
export function buildPond(g) {
  return g.once('pond', () => {
    const water = g.grid('pond_surface', { size: [POND.radius * 2, POND.radius * 2], rows: 64, cols: 64, center: [POND.x, POND.level, POND.z] });
    // A kernel is TSL (three.js's shader language) run once per point on the GPU. The page runs the same formula every
    // frame with the time in it, so the rings travel outward.
    return g.kernel('ripple', water, {
      writes: { P: 'f32x3' }, uniforms: { k: RIPPLE.k, amplitude: RIPPLE.amplitude, c: [POND.x, POND.level, POND.z] },
      code: (T, a) => {
        const r = T.length(a.P.xz.sub(a.u.c.xz));
        a.P.y.assign(a.u.c.y.add(T.sin(r.mul(a.u.k)).mul(a.u.amplitude).div(r.add(1.0))));
      },
    });
  });
}

export default graph('hello', g => {
  const terrain = buildGround(g), rocks = buildRocks(g), vine = buildVine(g), ripple = buildPond(g);
  const scene = g.merge('scene', [terrain, rocks, vine, ripple]);

  g.assert('hills_are_gentle', terrain, { expect: 'bbox.size.y < 4', values: ['bbox.size.y'] });
  // the pond holds its water (the bank stands above the level all round), as much as a paraboloid that deep holds
  g.assert('pond_holds_water', terrain, { expect: ['detail.pond.freeboard > 0.03', 'approx(detail.pond.volume, detail.pond.expected, 0.03)'], values: ['detail.pond.volume', 'detail.pond.expected'] });
  g.assert('rocks_are_watertight', rocks, { expect: ['mesh.openEdges == 0', 'points > 1000'] });
  g.assert('vine_lies_low', vine, { expect: ['bbox.size.y < 3', 'bbox.min.y > -1.5'], values: ['bbox.min.y', 'bbox.max.y'] });
  g.assert('ripple_stays_small', ripple, { expect: [`within(bbox.max.y, ${POND.level}, ${RIPPLE.amplitude})`, `within(bbox.min.y, ${POND.level}, ${RIPPLE.amplitude})`], values: ['bbox.min.y', 'bbox.max.y'] });
  g.output(scene);
});
