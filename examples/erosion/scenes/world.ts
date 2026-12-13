// Eroded world: an 8 km island raised by plate tectonics and carved by rivers over a few million years (uplift,
// streampower), then worn finer by rain and slumping (erode), with lakes in a few of its valleys.
import { graph } from 'daedala';

export const SIZE = 8192;          // metres, square, centred on 0
export const FINE = 1024;          // cells a side (8 m): the landscape, its erosion and every map the page reads

// the 8 m grid every stage below starts from
export function buildGrid(g) {
  return g.once('grid', () => g.heightfield('grid', { size: [SIZE, SIZE], dx: SIZE / FINE, layers: { height: '0' } }));
}

// A copy of a field with only the layers named: what later stages need, so a long chain of nodes (each cached whole) does
// not carry every layer an earlier op wrote.
export function keepLayers(g, name, src, layers) {
  return g.fieldwrangle(name, [buildGrid(g), src], {
    writes: layers, params: { layers },
    code: ({ input, params: q, ...out }) => { const f = [...input(1).geo.fields.values()][0]; for (const k of q.layers) out[k].set(f.layer(k)); },
  });
}

export function buildParams(g) {
  return g.once('params', () => ({
    seed: g.param('seed', { type: 'int', default: 7, min: 0, max: 9999, doc: 'Places the plates, the coast and the noise.' }),
    uplift: g.param('uplift', { type: 'number', default: 0.85, min: 0.2, max: 3, step: 0.05, doc: 'Tectonic uplift where plates collide head-on, mm/yr.' }),
    years: g.param('years', { type: 'number', default: 3, min: 0.5, max: 12, step: 0.5, doc: 'Geological time the rivers cut against the uplift, millions of years.' }),
    erosion: g.param('erosion', { type: 'number', default: 1, min: 0, max: 3, step: 0.1, doc: 'How much rain and slumping wear the fine terrain (1: as shipped; 0: none).' }),
    sea: g.param('sea', { type: 'number', default: 0, min: -150, max: 250, step: 5, doc: 'Sea level, m.' }),
  }));
}

// the island before any uplift: a low dome under a ragged coast, sea all round
export function buildBase(g) {
  return g.once('base', () => {
    const p = buildParams(g);
    const shore = g.fieldwrangle('island', buildGrid(g), {
      writes: ['height', 'land'], seed: p.seed, params: { half: SIZE / 2 },
      code: ({ n, x, z, height, land, fbm, smooth, params: q }) => {
        for (let i = 0; i < n; i++) {
          const u = x[i] / q.half, v = z[i] / q.half;
          const r = Math.hypot(u, v * 1.12) + 0.55 * fbm(u * 1.3 + 3.1, 0.5, v * 1.3 - 1.7, 3, 0.5) + 0.16 * fbm(u * 5 + 9.2, 1.5, v * 5 + 4.4, 3, 0.55);
          const l = 1 - smooth(0.55, 1.0, r);
          land[i] = l;
          height[i] = -700 + 820 * l;
        }
      },
    });
    const hills = g.fieldnoise('hills', shore, { amplitude: 60, size: 2400, octaves: 4, roughness: 0.5, seed: p.seed });
    return g.fieldnoise('rough', hills, { amplitude: 16, size: 420, octaves: 4, roughness: 0.55, seed: p.seed + 1 });
  });
}

// plates colliding under the island raise mountain belts; uplift fades out under the sea
export function buildTectonics(g) {
  return g.once('tectonics', () => {
    const p = buildParams(g);
    // the island's backbone: a range bent across it from south-west to north-east, plus the belts where plates meet
    const spines = [
      { points: [[-2700, 1900], [-1500, 900], [-300, 500], [900, -200], [2300, -1300]], height: 0.9, width: 800 },
      { points: [[-700, -2500], [-250, -1200], [350, -450]], height: 0.55, width: 650 },
      { points: [[600, 2400], [900, 1300], [1500, 600]], height: 0.4, width: 600 },
    ];
    const plates = g.uplift('plates', buildBase(g), { seed: p.seed, plates: 9, rate: p.uplift * 1e-3, width: 900, warp: 1600, rift: 0.25, background: 0.12, spines });
    // softened (a plate's own edge would stand as a cliff), varied along the belts, and only under the island
    return g.fieldwrangle('uplift_on_land', plates, {
      reads: ['land'], writes: ['uplift', 'hard'], seed: p.seed + 2, params: { r: 24 },
      code: ({ n, nx, nz, x, z, land, uplift, hard, fbm, smooth, params: q }) => {
        const a = Float32Array.from(uplift), b = new Float32Array(n);
        for (let pass = 0; pass < 2; pass++) {
          for (let k = 0; k < nz; k++) { let s = 0, c = 0; for (let i = -q.r; i < nx + q.r; i++) { if (i + q.r < nx) { s += a[k * nx + i + q.r]; c++; } if (i - q.r - 1 >= 0) { s -= a[k * nx + i - q.r - 1]; c--; } if (i >= 0 && i < nx) b[k * nx + i] = s / c; } }
          for (let i = 0; i < nx; i++) { let s = 0, c = 0; for (let k = -q.r; k < nz + q.r; k++) { if (k + q.r < nz) { s += b[(k + q.r) * nx + i]; c++; } if (k - q.r - 1 >= 0) { s -= b[(k - q.r - 1) * nx + i]; c--; } if (k >= 0 && k < nz) a[k * nx + i] = s / c; } }
        }
        for (let i = 0; i < n; i++) {
          uplift[i] = a[i] * smooth(0.15, 0.7, land[i]) * (0.75 + 0.6 * fbm(x[i] / 1800, 2.5, z[i] / 1800, 3, 0.5));
          // the rock: hard masses (half as erodible) that stand as peaks and spurs, soft ground between that the valleys open in
          const r = fbm(x[i] / 700, 7.1, z[i] / 700, 4, 0.55) + 0.35 * fbm(x[i] / 180, 1.3, z[i] / 180, 2, 0.5);
          hard[i] = Math.exp(Math.log(0.5) * smooth(0.0, 0.3, r) + Math.log(1.4) * smooth(0.0, -0.3, r));
        }
      },
    });
  });
}

// millions of years of rivers cutting into the rising ground (the stream-power law), sediment left in the valleys and
// on the shelf, hillslopes creeping and slumping to the talus angle
export function buildEvolution(g) {
  return g.once('evolution', () => {
    const p = buildParams(g);
    return g.streampower('landscape', buildTectonics(g), { years: p.years * 1e6, dt: 5000, K: 3.5e-5, m: 0.45, G: 1, kd: 0.02, kdSea: 2, talus: 37, seaLevel: p.sea, outlets: 'edges', Acrit: 0, erodibilityLayer: 'hard' });
  });
}

// the finish: lake basins in a few big valleys, the shore, then rain and slumping (erode): rills and fans, fresh scree
// under the steepest faces
export function buildTerrain(g) {
  return g.once('terrain', () => {
    const p = buildParams(g);
    // lakes: a few of the big valleys hold a basin (dug as a glacier would have, with a moraine across its mouth) that the
    // hydrology fills to its spill point; and the shore: the shelf the rivers built up to the waves is set a few metres
    // under the sea so it reads as shallows, with a beach rising out of it
    // hard beds in the upper slopes: the rock weathers back in ledges along its bedding (tilted a little, broken by noise),
    // strongest where the ground is steep and high
    const strata = g.fieldwrangle('strata', keepLayers(g, 'evolved', buildEvolution(g), ['height', 'area', 'alluvium', 'hard']), {
      reads: [], writes: ['height'], seed: p.seed + 6, params: { sea: p.sea, step: 52, blend: 0.32 },
      code: ({ n, nx, dx, x, z, height, fbm, smooth, params: q }) => {
        const h0 = Float32Array.from(height);
        for (let c = 0; c < n; c++) {
          const i = c % nx, l = i > 0 ? c - 1 : c, r = i < nx - 1 ? c + 1 : c, u = c >= nx ? c - nx : c, d = c + nx < n ? c + nx : c;
          const s = Math.atan(Math.hypot((h0[r] - h0[l]) / (2 * dx), (h0[d] - h0[u]) / (2 * dx))) * 180 / Math.PI;
          const w = q.blend * smooth(24, 38, s) * smooth(q.sea + 220, q.sea + 600, h0[c]);
          if (w <= 0) continue;
          const t = (h0[c] - q.sea + 0.012 * x[c] - 0.007 * z[c] + 30 * fbm(x[c] / 500, 4.4, z[c] / 500, 3, 0.5)) / (q.step * (1 + 0.35 * fbm(x[c] / 1400, 8.1, z[c] / 1400, 2, 0.5))), f = t - Math.floor(t);
          const sig = f * f * f / (f * f * f + (1 - f) * (1 - f) * (1 - f));
          height[c] = h0[c] + w * (Math.floor(t) + sig - t) * q.step * (1 + 0.35 * fbm(x[c] / 1400, 8.1, z[c] / 1400, 2, 0.5));
        }
        // and a grain of ribs and hollows finer than the rivers resolve, on land
        for (let c = 0; c < n; c++) height[c] += 7 * fbm(x[c] / 110, 0.37, z[c] / 110, 4, 0.55) * smooth(q.sea + 10, q.sea + 60, h0[c]);
      },
    });
    const basins = g.fieldwrangle('basins', strata, {
      reads: ['area'], writes: ['height', 'basin'], seed: p.seed + 4, params: { sea: p.sea, lakes: 3, apart: 1800, coast: 700 },
      code: ({ n, nx, nz, dx, x, z, height, area, basin, rand, fbm, smooth, params: q, detail }) => {
        // candidate sites: big valley floors (a few hundred thousand square metres drain through them) on gentle ground
        // inland, scored with a little chance so another seed picks others
        const cand = [];
        for (let j = 8; j < nz - 8; j += 4) for (let i = 8; i < nx - 8; i += 4) {
          const c = j * nx + i, h = height[c];
          if (area[c] < 3e5 || h < q.sea + 120 || h > q.sea + 700) continue;
          const gx = (height[c + 2] - height[c - 2]) / (4 * dx), gz = (height[c + 2 * nx] - height[c - 2 * nx]) / (4 * dx);
          if (Math.hypot(gx, gz) > 0.22) continue;
          let wet = false; for (let a = 0; a < 12 && !wet; a++) { const ii = Math.round(i + Math.cos(a * 0.5236) * q.coast / dx), jj = Math.round(j + Math.sin(a * 0.5236) * q.coast / dx); wet = ii < 0 || jj < 0 || ii >= nx || jj >= nz || height[jj * nx + ii] < q.sea; }
          if (!wet) cand.push([c, Math.log(area[c]) * (0.6 + 0.8 * rand(c, 1))]);
        }
        cand.sort((a, b) => b[1] - a[1]);
        const sites = [];
        for (const [c] of cand) { if (sites.length >= q.lakes) break; if (sites.every(s => Math.hypot(x[s.c] - x[c], z[s.c] - z[c]) > q.apart)) sites.push({ c, R: 220 + 140 * rand(c, 2), depth: 28 + 18 * rand(c, 3) }); }
        for (const s of sites) {
          // a basin drawn out along its valley (the way the ice went), its shore wandering
          const cx = x[s.c], cz = z[s.c], level = height[s.c] - 4, R = s.R, i0 = s.c % nx, j0 = Math.floor(s.c / nx), k = Math.ceil(2.4 * R / dx);
          const gx = (height[s.c + 6] - height[s.c - 6]), gz = (height[s.c + 6 * nx] - height[s.c - 6 * nx]), gm = Math.hypot(gx, gz) || 1, ux = gx / gm, uz = gz / gm;
          for (let j = Math.max(0, j0 - k); j < Math.min(nz, j0 + k); j++) for (let i = Math.max(0, i0 - k); i < Math.min(nx, i0 + k); i++) {
            const c = j * nx + i, ddx = x[c] - cx, ddz = z[c] - cz, a = (ddx * ux + ddz * uz) / 1.7, b = -ddx * uz + ddz * ux;
            const ang = Math.atan2(b, a), wob = 1 + 0.18 * Math.sin(3 * ang + s.R) + 0.1 * Math.sin(5 * ang + 2 * s.depth);
            const r = Math.hypot(a, b) / (R * wob);
            // the bowl, and banks rising from the shore at about 25 degrees where it cuts into the valley's sides
            if (r < 1) { height[c] = Math.min(height[c], level - s.depth * (1 - r * r) * (1 - r * r) - 1.5 * smooth(0.6, 1, 1 - r)); basin[c] = 1; }
            else { height[c] = Math.min(height[c], level + (r - 1) * R * wob * 0.47 * (1 + 0.5 * fbm(x[c] / 90, 2.2, z[c] / 90, 3, 0.5))); if (r < 1.35) height[c] = Math.max(height[c], level + 2.5 * Math.sin(Math.PI * (r - 1) / 0.35)); }
          }
        }
        detail.basins = sites.map(s => ({ x: x[s.c], z: z[s.c], radius: s.R, depth: s.depth, level: height[s.c] }));
        for (let c = 0; c < n; c++) height[c] -= 6 * (1 - smooth(q.sea - 2, q.sea + 6, height[c]));
      },
    });
    return g.erode('worn', basins, { iterations: Math.max(1, Math.round(200 * p.erosion)), dt: 0.05, rain: 0.006, capacity: 0.5, dissolve: 0.15, deposit: 0.2, evaporation: 0.1, talus: 42, thermalRate: 0.05, maxDepth: 1, seaLevel: p.sea, softnessLayer: 'hard' });
  });
}

export default graph('eroded-world', g => {
  const p = buildParams(g);
  const plates = buildTectonics(g), land = buildEvolution(g), worn = buildTerrain(g);
  // the plates raise the island (a rift may let a little of it sink)
  g.assert('uplift_on_the_island', plates, { expect: ['fields.terrain.layers.uplift.max > 0.5e-3', 'fields.terrain.layers.uplift.min > -2e-4', 'fields.terrain.layers.uplift.mean > 5e-5'], values: ['detail.uplift', 'fields.terrain.layers.uplift'] });
  // landscape evolution keeps mass exactly (what was raised, less what left the grid and what the rivers still carry),
  // makes a range of the right height with a drainage network that obeys Flint's law (concavity near m) where it is not
  // held at the talus angle
  g.assert('streampower_mass_balance', land, { expect: ['approx(detail.streampower.volume - detail.streampower.volume0, detail.streampower.uplifted - detail.streampower.exported - detail.streampower.transit, 1e-4)', 'detail.streampower.exported > 0'], values: ['detail.streampower.volume', 'detail.streampower.uplifted', 'detail.streampower.exported', 'detail.streampower.transit'] });
  g.assert('a_mountain_island', land, { expect: ['fields.terrain.layers.height.max > 700', 'fields.terrain.layers.height.max < 2500', 'fields.terrain.layers.height.min < -300', 'fields.terrain.layers.area.max > 5e6'], values: ['fields.terrain.layers.height', 'fields.terrain.layers.area.max'] });
  // the finish: erosion keeps ground plus sediment, lakes were dug, nothing overhangs
  g.assert('erode_keeps_mass', worn, { expect: ['approx(detail.erode.mass, detail.erode.mass0, 1e-4)', 'detail.erode.eroded > 1e6', 'detail.erode.maxSlopeDeg < 89'], values: ['detail.erode'] });
  g.assert('lake_basins', g.get('basins'), { expect: ['fields.terrain.layers.basin.max == 1', 'fields.terrain.layers.basin.mean > 0.001'], values: ['detail.basins'] });
  g.output(worn);
});
