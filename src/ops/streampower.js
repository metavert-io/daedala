// streampower: landscape evolution over geological time on the GPU (src/solvers/streampower.js): uplift against river
// incision, sediment laid down in floodplains, lakes, deltas and the sea, hillslope creep, talus, and optionally glaciers.
import { pickField } from './fields.js';
import { fail } from '../errors.js';
import { settle, trapGpuErrors } from '../host/gpu.js';
import { DIRS } from '../solvers/streampower.js';
import * as SH from './shapes.js';
import { plannedFits, plannedWork } from '../geo/limits.js';

// The work a stream-power run does (geo/limits.js WORK_LIMITS.streampower), in cell passes: every cell, every pass of every
// step (streampowerPasses), and SP_AFTER passes' worth a cell for the read-backs and the channels' statistics after it; a
// small grid counts as SP_FLOOR cells (each pass's dispatch takes its time whatever the grid). { units, product }
const SP_FLOOR = 1 << 16, SP_AFTER = 512;
export function streampowerWork(cells, steps, passes) {
  return { units: Math.max(cells, SP_FLOOR) * steps * passes + cells * SP_AFTER, product: `cell passes (${cells} cells${cells < SP_FLOOR ? `, counted as ${SP_FLOOR},` : ''} x ${steps} steps x ${passes} passes a step, and ${SP_AFTER} a cell after the run)` };
}
// The passes one step makes (src/solvers/streampower.js step): the fill and the drainage four each, the routing, the
// erosion, the sediment, the talus two, and the creep one to three (the solver splits a long step to keep it stable); the
// glaciers six more, the valley floors four
export function streampowerPasses({ kd, kdSea, dt, dx, ice, lateral }) {
  const sub = Math.min(3, Math.max(1, Math.ceil(Math.max(kd, kdSea) * dt / (0.2 * dx * dx))));
  return 13 + (sub % 2 === 0 ? sub + 1 : sub) + (ice ? 6 : 0) + (lateral ? 4 : 0);
}

// What the stream-power solver allocates for N cells, buffer by buffer, in values (src/solvers/streampower.js
// createStreamPower, readback): on the CPU the uplift, erodibility and rain it is given (copied) and the outlets (bytes); each
// cell's inputs, ice and sediment state, and the two halves of its outflow and their flood fill (vec4s twice), the routing
// and the drainage twice (vec2s), the height twice, the sediment twice and what left, each on the GPU and in the array
// three.js keeps of it; read back, all of those once (and the height again) and the six layers it works out from them. It
// reads back twice: the height of the first is kept.
function streampowerBuffers(N) {
  const both = (v, what) => [[v, `${what} on the GPU`], [v, `${what} (the array three.js keeps of it)`]];
  const out = [[N, 'uplift'], [N, 'erodibility'], [N, 'rain'], [N / 4, 'outlets']];
  for (const what of ['inputs', 'soil', 'ice', "ice's second buffer", 'outflow (first half)', 'outflow (second half)', 'flood fill', "flood fill's second buffer"]) out.push(...both(4 * N, what));
  for (const what of ['routing', "routing's second buffer", 'drainage', "drainage's second buffer"]) out.push(...both(2 * N, what));
  for (const what of ['height', "height's second buffer", 'sediment', "sediment's second buffer", 'export']) out.push(...both(N, what));
  out.push([N, 'height read back'], [2 * N, 'routing read back'], [2 * N, 'drainage read back'], [4 * N, 'soil read back'], [N, 'sediment read back'], [N, 'export read back'], [4 * N, 'ice read back']);
  for (const what of ['filled surface', 'drainage area', 'ice flux', 'alluvium', 'ice depth', "height's copy", 'earlier height']) out.push([N, what]);
  out.push([N / 4, 'receivers']);
  return out;
}

// Channel diagnostics from a routed surface: drainage area A (m^2), receivers (D8 codes, 8 outlet, -1 none), heights.
//   slopeArea: least squares of log S = log ks - theta log A over cells with A >= minArea (S to the receiver, S > 0)
//   hack: least squares of log L = log c + h log A, L the longest flow path upstream of the cell (m), over cells A >= minArea
export function channelStats({ nx, nz, dx, height, receiver, area, minArea }) {
  const N = nx * nz, rcv = new Int32Array(N).fill(-1);
  for (let i = 0; i < N; i++) { const c = receiver[i]; if (c >= 0 && c < 8) { const x = i % nx + DIRS[c][0], z = Math.floor(i / nx) + DIRS[c][1]; if (x >= 0 && z >= 0 && x < nx && z < nz) rcv[i] = z * nx + x; } }
  // longest path: visit donors before receivers (order by number of donors left, Kahn)
  const indeg = new Int32Array(N); for (let i = 0; i < N; i++) if (rcv[i] >= 0) indeg[rcv[i]]++;
  const Lup = new Float64Array(N), queue = []; for (let i = 0; i < N; i++) if (!indeg[i]) queue.push(i);
  for (let q = 0; q < queue.length; q++) { const i = queue[q], r = rcv[i]; if (r < 0) continue; const d = Math.hypot((i % nx) - (r % nx), Math.floor(i / nx) - Math.floor(r / nx)) * dx; Lup[r] = Math.max(Lup[r], Lup[i] + d); if (--indeg[r] === 0) queue.push(r); }
  const fit = (pairs) => { let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0, syy = 0; for (const [x, y] of pairs) { n++; sx += x; sy += y; sxx += x * x; sxy += x * y; syy += y * y; } if (n < 3) return null; const b = (n * sxy - sx * sy) / (n * sxx - sx * sx), a = (sy - b * sx) / n, r = (n * sxy - sx * sy) / Math.sqrt((n * sxx - sx * sx) * (n * syy - sy * sy)); return { slope: b, intercept: a, r2: r * r, n }; };
  const sa = [], hk = [];
  for (let i = 0; i < N; i++) {
    const r = rcv[i]; if (r < 0 || area[i] < minArea) continue;
    const d = Math.hypot((i % nx) - (r % nx), Math.floor(i / nx) - Math.floor(r / nx)) * dx, S = (height[i] - height[r]) / d;
    if (S > 0) sa.push([Math.log10(area[i]), Math.log10(S)]);
    if (Lup[i] > 0) hk.push([Math.log10(area[i]), Math.log10(Lup[i])]);
  }
  const a = fit(sa), b = fit(hk);
  return {
    slopeArea: a ? { theta: -a.slope, ks: 10 ** a.intercept, r2: a.r2, cells: a.n } : null,
    hack: b ? { h: b.slope, c: 10 ** b.intercept, r2: b.r2, cells: b.n } : null,
    longest: Lup,
  };
}

const layerName = { type: 'string', default: '' };
const streampower = {
  name: 'streampower', version: 1, category: 'fields',
  summary: 'Landscape evolution on the GPU over geological time: tectonic uplift against river incision (the stream-power law, solved implicitly), sediment laid down in floodplains, lakes, deltas and on the sea floor, hillslope creep and talus, and optionally valley glaciers cutting U-shaped troughs and fjords. Writes height, area (drainage, m^2), discharge, filled, lake, alluvium, erosion and ice.',
  inputs: { min: 1, max: 1, doc: "A height field with a 'height' layer (m), and the layers named in the settings." },
  settings: {
    field: { type: 'string', default: '', doc: 'Which field (default: the only one).' },
    years: { type: 'number', max: 1e10, default: 5e6, min: 0, doc: 'Geological time to run, years.' },
    dt: { type: 'number', default: 5000, min: 1, doc: 'Years a step. The river solver is implicit (any step is stable); creep and the sediment move one cell a step, so shorter steps give finer deltas.' },
    K: { type: 'number', default: 5e-6, min: 0, doc: 'Erodibility in the stream-power law E = K A^m S, in m^(1-2m)/yr.' },
    m: { type: 'number', default: 0.45, min: 0.1, max: 1, doc: 'Area exponent m (n is 1): the river profiles\' concavity at steady state.' },
    G: { type: 'number', default: 1, min: 0, doc: 'Deposition: a cell lays down a share G x cell area / drainage area of the sediment passing (0: none, rivers carry everything to the sea).' },
    kd: { type: 'number', default: 0.02, min: 0, doc: 'Hillslope creep on land, m^2/yr.' },
    kdSea: { type: 'number', default: 2, min: 0, doc: 'Creep under the sea, m^2/yr (spreads deltas and shelves).' },
    talus: { type: 'number', default: 40, min: 1, max: 89, doc: 'Steepest stable slope, degrees.' },
    seaLevel: { type: 'number', default: -1e9, doc: 'Cells below this are sea: base level for the rivers. Default: no sea.' },
    outlets: { type: 'enum', values: ['edges', 'layer', 'sea'], default: 'edges', doc: "Where water leaves: the grid's edge cells (held at their height), the cells where outletLayer > 0.5, or only the sea." },
    outletLayer: layerName,
    upliftLayer: { type: 'string', default: 'uplift', doc: "Layer of uplift in m/yr (from the uplift op). If the field has none, uplift (number) is used." },
    uplift: { type: 'number', default: 0, doc: 'Uniform uplift, m/yr, when the field has no upliftLayer.' },
    erodibilityLayer: { ...layerName, doc: 'Layer multiplying K per cell (hard rock 0.3, soft 2).' },
    rainLayer: { ...layerName, doc: 'Layer weighting drainage area per cell (relative rain, mean about 1).' },
    rainRate: { type: 'number', default: 1, min: 0, doc: 'Mean rain minus evaporation, m/yr: turns drainage area into discharge (m^3/s) in the discharge layer.' },
    ice: {
      type: 'object', default: {}, doc: 'Glaciers: { ela (m, equilibrium line altitude), beta (mass balance per metre above it, 1/yr; 0.004), maxAcc (m/yr; 1.2), maxAbl (m/yr; 6), Kg (abrasion per metre of ice per unit slope, 1/yr; 6e-5) }. {} is off.',
      check: (v, key, op, node) => { if (!Object.keys(v).length) return {}; if (!Number.isFinite(v.ela)) fail('setting_type', `ice needs ela (m), got ${JSON.stringify(v)}.`, { node, op: op.name }); return { ...v }; },
    },
    lateral: { type: 'object', check: SH.shaped(SH.obj({ Amin: SH.num(0, 1e15), width: SH.num(0, 1e3), max: SH.num(0, 1e6), rate: SH.num(0, 1e3), rise: SH.num(0, 1e3) })), default: {}, doc: 'Valley floors: big rivers (drainage above Amin, m^2) plane their valleys flat to a half-width of width x sqrt(A) (max m), rising by rise per metre from the river, at rate per year of the excess: { Amin: 2e7, width: 0.008, max: 1200, rate: 1e-4, rise: 0.004 }. {} is off.' },
    Acrit: { type: 'number', default: 0, min: 0, doc: 'Drainage area (m^2) where channels begin: below about half of it only creep shapes the slopes (0: rivers everywhere, the plain stream-power law).' },
    diagnostics: { type: 'number', default: 0, min: 0, doc: 'Drainage area (m^2) above which cells count as channels for the slope-area and Hack fits in detail.streampower (0: 100 cells).' },
  },
  reads: ['field: height, uplift?, erodibilityLayer?, rainLayer?, outletLayer?'],
  writes: ['field: height, area, discharge, filled, lake, alluvium, erosion, ice (iceflux, m^3/yr)', 'detail.streampower: steps, volume0, volume, uplifted, exported, transit (m^3), steady (mean |dh/dt| / mean uplift, last tenth), slopeArea { theta, ks, r2 }, hack { h, c, r2 }'],
  example: "g.streampower('carved', risen, { years: 8e6, dt: 5000, K: 5e-6, m: 0.45, seaLevel: 0 })",
  pitfalls: [
    'n is 1: the implicit solver is exact for it. Concavity at steady state is m (theta in detail.streampower.slopeArea).',
    'Drainage area and the filled surface are updated by a few sweeps a step, carried from step to step: the first few hundred steps route on a network still forming. Run long enough for the field to reach steady state if you compare with steady-state answers (detail.streampower.steady near 0).',
    'Sediment moves one cell a step: with long steps and long rivers a lot of it is in transit (detail.streampower.transit). Mass is exact: volume - volume0 = uplifted - exported - transit.',
    'Glaciers here are a flux approximation (thickness from the ice flux, spread across the valley), not ice dynamics.',
  ],
  cook: async (ctx, [src], s) => {
    const g = src.clone();
    const [, f] = pickField(ctx, g, s.field);
    if (!f.layers.has('height')) ctx.fail('missing_layer', "streampower needs the field's 'height' layer.");
    const layer = (what, name) => (f.layers.has(name) ? f.layer(name) : ctx.fail('missing_layer', `${what} names the layer '${name}', which the field does not have.`, { hint: `Layers here: ${[...f.layers.keys()].join(', ')}.` }));
    const [nx, nz] = f.dims, N = nx * nz, dx = f.dx, area = dx * dx;
    // the work, before anything is made or the GPU is asked for (streampowerWork: every step's passes over every cell)
    const steps = Math.max(1, Math.round(s.years / s.dt)), tail = Math.max(1, Math.floor(steps / 10));
    const work = streampowerWork(N, steps, streampowerPasses({ kd: s.kd, kdSea: s.kdSea, dt: s.dt, dx, ice: Object.keys(s.ice).length > 0, lateral: Object.keys(s.lateral).length > 0 }));
    plannedWork(ctx.limits, 'streampower', work.units, { where: 'streampower', product: work.product, ask: 'Fewer years, a longer dt or a coarser field' });
    // what the field comes out with (the layers it has and the ones the run adds) and what the cook holds while it runs (the
    // solver's buffers on the GPU and read back; the start's height, uplift and outlets; the layers worked out after; the
    // channels' statistics: each cell's receiver and donors (Int32), its longest path upstream (Float64), a queue and two
    // lists of pairs in plain arrays), before any is made or the GPU is asked for
    const adds = ['height', 'area', 'discharge', 'filled', 'lake', 'alluvium', 'erosion', 'ice', 'iceflux'].filter(k => !f.layers.has(k)).length;
    plannedFits(ctx.limits, { values: (f.layers.size + adds) * N }, `streampower (${f.layers.size + adds} layers of ${nx} x ${nz} cells)`);
    for (const [v, what] of streampowerBuffers(N)) ctx.reserve(v, `the stream-power solver's ${what} (${nx} x ${nz} cells)`);
    for (const [v, what] of [[N, 'receivers'], [N, 'donors'], [2 * N, 'longest paths'], [2 * N, 'queue (plain)'], [6 * N, 'slope-area pairs (plain)'], [6 * N, 'length-area pairs (plain)']]) ctx.reserve(v, `the channels' ${what}`);
    const cellLayer = (what, Type = Float32Array) => ctx.alloc(Type, N, `streampower's ${what}`);
    const h0 = cellLayer('starting height'); h0.set(f.layer('height'));
    const uplift = cellLayer('uplift'); if (f.layers.has(s.upliftLayer)) uplift.set(f.layer(s.upliftLayer)); else uplift.fill(s.uplift);
    let outlet = null;
    if (s.outlets === 'layer') { const L = layer('outletLayer', s.outletLayer || '(none)'); outlet = cellLayer('outlets', Uint8Array); for (let i = 0; i < N; i++) outlet[i] = L[i] > 0.5 ? 1 : 0; }
    else if (s.outlets === 'sea') outlet = cellLayer('outlets', Uint8Array);
    const gpu = await ctx.gpu();
    const { createStreamPower } = await import('../solvers/streampower.js');
    const sp = createStreamPower(gpu.renderer, { nx, nz, dx, height: h0, uplift, outlet, erodibility: s.erodibilityLayer ? layer('erodibilityLayer', s.erodibilityLayer) : null, rain: s.rainLayer ? layer('rainLayer', s.rainLayer) : null, sea: s.seaLevel, K: s.K, m: s.m, G: s.G, kd: s.kd, kdSea: s.kdSea, talus: s.talus, Acrit: s.Acrit, lateral: Object.keys(s.lateral).length ? s.lateral : undefined, ice: Object.keys(s.ice).length ? s.ice : undefined });
    sp.U.dt.value = s.dt;
    if (Object.keys(s.ice).length) { sp.U.ela.value = s.ice.ela; sp.U.iceOn.value = 1; }
    let r, before;
    const run = async n => { for (let k = 0; k < n; k += 100) { sp.step(Math.min(100, n - k)); await settle(gpu); } };
    await trapGpuErrors(gpu, 'the stream-power solver', async () => {
      await run(steps - tail); before = (await sp.readback()).height;
      await run(tail); r = await sp.readback();
    });
    const isOutlet = i => (outlet ? outlet[i] : (i % nx === 0 || i % nx === nx - 1 || i < nx || i >= N - nx));
    let v0 = 0, v1 = 0, upl = 0, change = 0, umean = 0, uc = 0;
    const erosion = cellLayer('erosion layer'), lake = cellLayer('lake layer'), discharge = cellLayer('discharge layer');
    for (let i = 0; i < N; i++) {
      if (!Number.isFinite(r.height[i])) ctx.fail('sim_diverged', `The landscape became ${r.height[i]} at cell ${i}.`, { hint: 'Lower K or dt.' });
      v0 += h0[i]; v1 += r.height[i];
      if (!isOutlet(i)) { upl += uplift[i]; umean += Math.abs(uplift[i]); uc++; change += Math.abs(r.height[i] - before[i]); }
      erosion[i] = h0[i] - r.height[i];
      lake[i] = r.height[i] >= s.seaLevel ? Math.max(0, r.filled[i] - r.height[i]) : 0;
      discharge[i] = r.area[i] * s.rainRate / 3.15576e7;
    }
    const diag = channelStats({ nx, nz, dx, height: r.height, receiver: r.receiver, area: r.area, minArea: s.diagnostics || 100 * area });
    for (const [k, v] of [['height', r.height], ['area', r.area], ['discharge', discharge], ['filled', r.filled], ['lake', lake], ['alluvium', r.alluvium], ['erosion', erosion], ['ice', r.iceDepth], ['iceflux', r.iceFlux]]) f.setLayer(k, v);
    const tailYears = tail * s.dt;
    g.detail.streampower = {
      steps, years: steps * s.dt, volume0: v0 * area, volume: v1 * area, uplifted: upl * s.dt * steps * area, exported: r.exported, transit: r.transit,
      steady: uc && umean ? (change / uc / tailYears) / (umean / uc) : 0,
      slopeArea: diag.slopeArea, hack: diag.hack,
    };
    return g;
  },
};

export default [streampower];
