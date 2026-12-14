// climate: rain from a prevailing wind over the terrain (Smith and Barstad's linear orographic model: wet windward slopes, a
// dry lee), temperature from latitude and height, the snowline, and biomes (src/solvers/climate.js).
import { pickField } from './fields.js';
import { climate as runClimate, biomes, BIOMES } from '../solvers/climate.js';
import { plannedFits } from '../geo/limits.js';

// What the climate model holds for nx x nz cells, array by array, in values (src/solvers/climate.js climate, orographicRain
// and biomes): the ground's transform, padded with flat ground (half the field's longer side each way) to a power of two
// along each axis, real and imaginary parts (Float64), one transform at a time (upslope runs a second); the heights
// relative to the sea, the rate, rain and temperature, the biomes (bytes); with upslope, the heights again, the rate before
// clipping and the layer made from it.
function climateArrays(nx, nz, upslope) {
  const pow2 = n => 2 ** Math.ceil(Math.log2(n)), pad = Math.floor(Math.max(nx, nz) / 2), padded = pow2(nx + 2 * pad) * pow2(nz + 2 * pad), N = nx * nz;
  const out = [[2 * padded, "transform's real part"], [2 * padded, "transform's imaginary part"]];
  for (const what of ['relative heights', 'rate', 'rain', 'temperature', ...(upslope ? ['heights for upslope', 'rate for upslope', 'rainRate layer'] : [])]) out.push([N, what]);
  out.push([N / 4, 'biomes']);
  return out;
}

const climateOp = {
  name: 'climate', version: 1, category: 'fields',
  summary: "Climate over a height field: orographic rain from a prevailing wind (Smith and Barstad 2004: wet windward slopes, rain falling past the crests, a dry lee), air temperature from latitude and the lapse rate, the snowline, and biomes (Whittaker). Writes rain (mm/yr), temperature (C), slope and biome (codes in detail.climate.biomes).",
  inputs: { min: 1, max: 1, doc: "A height field with a 'height' layer (m)." },
  settings: {
    field: { type: 'string', default: '', doc: 'Which field (default: the only one).' },
    wind: { type: 'number', default: 0, doc: 'Direction the moist wind blows toward, degrees (0 = +x, 90 = +z).' },
    windSpeed: { type: 'number', default: 10, min: 0.1, doc: 'Its speed, m/s.' },
    latitude: { type: 'number', default: 45, min: -90, max: 90 },
    seaTemp: { type: 'number', default: -999, doc: 'Mean annual temperature at sea level, C (default: from the latitude).' },
    lapse: { type: 'number', default: 6.5, min: 0, doc: 'Cooling with height, C per km.' },
    seaLevel: { type: 'number', default: 0 },
    annual: { type: 'number', default: 900, min: 0, doc: 'Background rain, mm/yr (falls everywhere, before the mountains add or take any).' },
    wetFraction: { type: 'number', default: 0.35, min: 0, max: 1, doc: 'Share of the year the moist wind blows (scales the orographic part into a yearly total).' },
    Cw: { type: 'number', default: 0.004, min: 0, doc: 'Uplift sensitivity, kg/m^3 (how much water rising air gives up).' },
    Hw: { type: 'number', default: 2500, min: 0, doc: 'Water vapour scale height, m.' },
    tauC: { type: 'number', default: 1000, min: 0, doc: 'Seconds to turn cloud water into rain or snow.' },
    tauF: { type: 'number', default: 1000, min: 0, doc: 'Seconds for it to fall.' },
    N: { type: 'number', default: 0.005, min: 0, doc: 'Moist buoyancy frequency, 1/s.' },
    upslope: { type: 'bool', default: false, doc: 'Write rainRate: the model\'s rate in mm/h before clipping at zero and before the background (for checks).' },
  },
  reads: ['field: height'], writes: ['field: rain, temperature, slope, biome, rainRate?', 'detail.climate: snowline, biomes, rain { windward, lee }'],
  example: "g.climate('weather', land, { wind: 0, windSpeed: 12, latitude: 48, annual: 700 })",
  pitfalls: ['The model is linear: very high mountains in a weak wind over-predict; it ignores where the air comes from beyond the field (edges are padded with flat ground).', 'Biome needs water to be known for the water class: layers water (> 0.5) mark water cells if the field has one.'],
  cook(ctx, [src], s) {
    const g = src.clone();
    const [, f] = pickField(ctx, g, s.field);
    if (!f.layers.has('height')) ctx.fail('missing_layer', "climate needs the field's 'height' layer.");
    const [nx, nz] = f.dims, dx = f.dx, h = f.layer('height'), a = s.wind * Math.PI / 180;
    // what the field comes out with (the layers it has and the ones climate adds) and what the cook holds while it works (the
    // model's arrays: a thin field pads to a vast square; the slope, water and biome layers here), before any is made
    const adds = ['rain', 'temperature', 'slope', 'biome', ...(s.upslope ? ['rainRate'] : [])].filter(k => !f.layers.has(k)).length;
    plannedFits(ctx.limits, { values: (f.layers.size + adds) * nx * nz }, `climate (${f.layers.size + adds} layers of ${nx} x ${nz} cells)`);
    for (const [v, what] of climateArrays(nx, nz, s.upslope)) ctx.reserve(v, `the climate model's ${what} (${nx} x ${nz} cells)`);
    const opts = { nx, nz, dx, height: h, wind: [Math.cos(a) * s.windSpeed, Math.sin(a) * s.windSpeed], latitude: s.latitude, seaTemp: s.seaTemp > -900 ? s.seaTemp : undefined, lapse: s.lapse, seaLevel: s.seaLevel, annual: s.annual, wetFraction: s.wetFraction, Cw: s.Cw, Hw: s.Hw, tauC: s.tauC, tauF: s.tauF, N: s.N };
    const c = runClimate(opts);
    const slope = ctx.alloc(Float32Array, nx * nz, "climate's slope layer");
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
      const at = (x, z) => h[Math.min(nz - 1, Math.max(0, z)) * nx + Math.min(nx - 1, Math.max(0, x))];
      slope[k * nx + i] = Math.hypot(at(i + 1, k) - at(i - 1, k), at(i, k + 1) - at(i, k - 1)) / (2 * dx);
    }
    const water = ctx.alloc(Uint8Array, nx * nz, "climate's water cells"), wl = f.layers.has('water') ? f.layer('water') : null;
    for (let i = 0; i < water.length; i++) water[i] = wl ? (wl[i] > 0.5 ? 1 : 0) : (h[i] < s.seaLevel ? 1 : 0);
    const b = biomes({ temperature: c.temperature, rain: c.rain, slope, height: h, water, seaLevel: s.seaLevel });
    const biome = ctx.alloc(Float32Array, nx * nz, "climate's biome layer"); biome.set(b);
    f.setLayer('rain', c.rain); f.setLayer('temperature', c.temperature); f.setLayer('slope', slope); f.setLayer('biome', biome);
    if (s.upslope) {
      // the rate before clipping: rerun without the clip by adding a large background and taking it off again
      const { orographicRain } = runClimate.helpers;
      const big = 1e6, r = orographicRain({ ...opts, height: h.map(v => v - s.seaLevel), background: big });
      f.setLayer('rainRate', r.map(v => v - big));
    }
    // windward and lee: mean rain on land cells whose ground rises (falls) along the wind
    let ww = 0, nw = 0, le = 0, nl = 0; const ux = Math.cos(a), uz = Math.sin(a);
    for (let k = 1; k < nz - 1; k++) for (let i = 1; i < nx - 1; i++) {
      const c0 = k * nx + i; if (h[c0] - s.seaLevel < 50) continue;
      const d = ((h[c0 + 1] - h[c0 - 1]) * ux + (h[c0 + nx] - h[c0 - nx]) * uz) / (2 * dx);
      if (d > 0.02) { ww += c.rain[c0]; nw++; } else if (d < -0.02) { le += c.rain[c0]; nl++; }
    }
    g.detail.climate = { snowline: c.snowline, biomes: BIOMES, rain: { windward: nw ? ww / nw : 0, lee: nl ? le / nl : 0 }, seaTemp: opts.seaTemp ?? null };
    return g;
  },
};

export default [climateOp];
