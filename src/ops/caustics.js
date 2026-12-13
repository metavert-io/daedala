// caustics: the bright net a moving water surface throws on the floor (src/solvers/caustics.js), at a set of depths: from an
// ocean of its own (wind waves on a repeating tile) or from any water surface given as a height field.
import { Geometry, Field } from '../geo/geometry.js';
import { fail } from '../errors.js';
import { trapGpuErrors } from '../host/gpu.js';

const caustics = {
  name: 'caustics', version: 2, category: 'simulate',
  summary: 'Caustics: sunlight focused by a moving water surface onto what lies below, by the density of refracted rays (Snell\'s law, with a little dispersion so the bright lines fringe with colour). From an ocean on a repeating tile, or any water surface given as a height field (its surface layer). Outputs a height field over the tile with one layer per depth (c0, c1...: the light\'s gain, 1 on average) and their red and blue; detail.caustics has each depth\'s mean, peak and contrast.',
  inputs: { min: 0, max: 1, doc: 'Optional: a water surface as a height field (layer surface: its height above the mean level); it is treated as repeating over its extent.' },
  settings: {
    surface: { type: 'string', default: 'height', doc: "The input field's layer holding the water surface's height above its mean level." },
    tile: { type: 'number', default: 16, min: 0.1, doc: 'Without an input: the ocean repeats over this tile (m).' },
    wind: { type: 'number', default: 6, min: 0, doc: 'Without an input: the wind making the waves (m/s).' },
    heading: { type: 'number', default: 0, doc: 'Where the wind blows toward (degrees from +x toward +z).' },
    fetch: { type: 'number', default: 20000, min: 100 },
    components: { type: 'int', default: 32, min: 4, max: 256 },
    seed: { type: 'number', default: 1 },
    time: { type: 'number', default: 0 },
    res: { type: 'int', default: 256, min: 8, max: 2048, doc: 'Texels per side of the tile.' },
    rays: { type: 'int', default: 2, min: 1, max: 8, doc: 'Rays per texel per side.' },
    depths: { type: 'numbers', default: [1, 2.5, 5, 10, 20], doc: 'Depths below the mean level (m) where the light is counted.' },
    ior: { type: 'number', default: 1.333, min: 1 },
    dispersion: { type: 'number', default: 0.006, min: 0, max: 0.05, doc: 'How much the index differs for red and blue (0: one colour).' },
    sun: { type: 'vec3', default: [0, 1, 0], doc: 'Toward the sun.' },
    method: { type: 'enum', values: ['jacobian', 'splat'], default: 'jacobian', doc: "'jacobian': the area each ray's light spreads over (smooth, sharp, nearest source past a focus); 'splat': rays counted where they land (every source, noisy unless rays are many)." },
  },
  reads: ['height field (surface)'], writes: ["field 'caustics': layers c0.. (green), r0.., b0..", 'detail.caustics'],
  example: "g.caustics('net', { wind: 6, tile: 16, depths: [2, 5, 10], sun: [0.3, 0.9, 0.1] })",
  pitfalls: ['The pattern repeats over the tile: a surface given as a height field should repeat over its extent too.', 'Pages run daedala/solvers/caustics every frame and light their materials with node(positionWorld).'],
  check(s, node) { if (!s.depths.length || s.depths.some(d => !(d > 0))) fail('setting_range', `depths must be positive metres (node '${node}').`, { node, op: 'caustics' }); },
  cook: async (ctx, [src], s) => {
    const T = await import('three/tsl'), { createCaustics } = await import('../solvers/caustics.js');
    let height, tile = s.tile, origin = [0, 0];
    if (src) {
      const f = [...src.fields.values()].find(q => q.kind === 'height' && q.layers.has(s.surface));
      if (!f) fail('missing_layer', `The input has no height field with a '${s.surface}' layer.`, { hint: "Give the water's surface height above its mean level, e.g. a fieldwrangle writing surface = height + water - level." });
      if (f.dims[0] !== f.dims[1]) fail('setting_range', 'The surface must be a square height field (it repeats over its extent).');
      const [n] = f.dims, buf = T.instancedArray(Float32Array.from(f.layer(s.surface)), 'float').toReadOnly();
      tile = n * f.dx; origin = [f.origin[0], f.origin[2]];
      // bilinear between cell centres, wrapping round
      height = xz => { const q = xz.sub(T.vec2(...origin)).div(f.dx).sub(0.5), fl = T.floor(q), t = q.sub(fl), i = T.int(fl.x), k = T.int(fl.y);
        const at = (a, b) => buf.element(k.add(b).mod(n).add(n).mod(n).mul(n).add(i.add(a).mod(n).add(n).mod(n)));
        return T.mix(T.mix(at(0, 0), at(1, 0), t.x), T.mix(at(0, 1), at(1, 1), t.x), t.y); };
    } else {
      const { createOcean } = await import('../solvers/ocean.js');
      const sea = createOcean({ wind: s.wind, heading: s.heading * Math.PI / 180, fetch: s.fetch, tile: s.tile, components: s.components, seed: s.seed });
      sea.tsl.uniforms.time.value = s.time;
      height = xz => sea.tsl.height(xz, sea.tsl.uniforms.time);
      ctx.log(`ocean Hs ${sea.stats.Hs.toFixed(3)} m`);
    }
    const gpu = await ctx.gpu();
    const c = createCaustics(gpu.renderer, { height, tile, origin, res: s.res, rays: s.rays, depths: s.depths, ior: s.ior, dispersion: s.dispersion, sun: s.sun, method: s.method });
    let out;
    // (twice: the Jacobian scales each slice by its mean on the update before)
    await trapGpuErrors(gpu, 'the caustics', async () => { c.update(); c.update(); out = await c.readback(); });
    const R = s.res, f = new Field({ kind: 'height', dims: [R, R], origin: [origin[0], 0, origin[1]], dx: tile / R });
    const stats = [];
    c.depths.forEach((d, q) => {
      const sl = out.slices[q], g = new Float32Array(R * R), r = new Float32Array(R * R), b = new Float32Array(R * R);
      let mean = 0, peak = 0, sq = 0;
      for (let i = 0; i < R * R; i++) { r[i] = sl[i * 3]; g[i] = sl[i * 3 + 1]; b[i] = sl[i * 3 + 2]; mean += g[i]; sq += g[i] * g[i]; peak = Math.max(peak, g[i]); }
      mean /= R * R;
      f.setLayer(`c${q}`, g); f.setLayer(`r${q}`, r); f.setLayer(`b${q}`, b);
      stats.push({ depth: d, mean: +mean.toPrecision(6), peak: +peak.toPrecision(6), contrast: +(Math.sqrt(Math.max(sq / (R * R) - mean * mean, 0)) / mean).toPrecision(6) });
    });
    const g = new Geometry(); g.fields.set('caustics', f);
    g.detail.caustics = { tile, res: R, rays: s.rays, depths: c.depths, perDepth: stats };
    return g;
  },
};

export default [caustics];
