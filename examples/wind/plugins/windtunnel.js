// This example's own op, as a project plugin (Daedala loads a project's plugins/ folder with its scenes): windslices.
//
// Daedala's smoke op gives the air as it is at the end of a run. The page plays a loop of the air in motion, so this op runs
// the same solver (daedala/solvers/smoke as a wind tunnel: air in at x-min at the inflow speed, out at x-max, an open top, the
// floor and sides closed) and records the velocity at intervals once the wake has formed, each time resampled onto a grid for
// the page, with the vorticity (the length of the curl). It also measures what the checks need: the flow in and out of the
// box, the divergence left after the pressure solve, statistics of the wake, and the velocity at probe points after the
// spin-up, from which it measures how often the wake sheds eddies: the peak of the spectrum of the velocity across the
// stream, averaged over the probes (one probe alone is no measure of it: behind a twisted body the wake is turbulent at
// every frequency, and a probe near the middle of the wake swings at twice the shedding frequency along the stream).
import { definePlugin, Geometry, Field, DaedalaError } from 'daedala';
import { createSmoke } from 'daedala/solvers/smoke';
import { createSdf } from 'daedala/solvers/sdf';

const vec3 = (doc, def) => ({ type: 'vec3', ...(def ? { default: def } : { required: true }), doc });
const point = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);

// What one run may ask for, checked when the graph is built (before the GPU or any buffer is touched):
//   cells:    the tunnel's cells, and the resampling grid's (as the smoke op's grid)
//   values:   the numbers the grid's layers hold, four for each slice and the solid one (GEO_LIMITS.values)
//   steps:    solver steps in the whole run, the spin-up included (the example's longest is about 1 300)
//   probes:   probe points
//   records:  probe velocities recorded, a probe each step (a storage buffer of 16 bytes each: within the 128 MiB WebGPU
//             guarantees one may hold)
//   spectrum: the spectra's work, samples after the spin-up squared times (probes + 1): both are direct Fourier sums over
//             about twice as many frequencies as samples (the example's is about 4e7)
export const WIND_LIMITS = Object.freeze({ cells: 16e6, values: 1 << 28, steps: 100000, probes: 256, records: 1 << 23, spectrum: 2 ** 31 });

// The run a node's settings ask for (the tunnel's and the grid's dims, the steps), or a DaedalaError 'setting_range' saying
// which setting asks for too much. The op's check calls it when the graph is built, and its cook again.
// The numbers a run holds in all, worked out from its buffers: the smoke solver's (each once on the CPU and once on the GPU:
// two velocities a face, its MacCormack fields, four a face more, and 20 a cell), the probes' record, the slices' grid and
// one velocity read back. Held to the node's values (ctx.limits, else GEO_LIMITS.values: 2^28) when the graph is built, as
// the run's other bounds are.
export function runValues({ NC, NU, NV, NW, GC, slices, records }) {
  const faces = NU + NV + NW;
  return faces * 2 + faces * 4 + NC * 20 + records * 4 + GC * (4 * slices + 1) + faces;
}
// The largest of those buffers, in bytes (one storage buffer each): the sources (a vec4 a cell), a MacCormack field (a vec2
// a face), the probes' record (a vec4 each)
export const largestBuffer = ({ NC, NU, NV, NW, records }) => Math.max(NC * 16, Math.max(NU, NV, NW) * 8, records * 16);

export function plan(s, node = 'windslices', limits = undefined) {
  const bad = (m, hint) => { throw new DaedalaError('setting_range', `windslices (node '${node}'): ${m}`, { node, op: 'windslices', hint }); };
  const L = WIND_LIMITS;
  const dims = s.max.map((v, c) => Math.round((v - s.min[c]) / s.dx)), NC = dims[0] * dims[1] * dims[2];
  if (dims.some(d => !(d >= 4))) bad('the tunnel must be at least four cells along each axis.');
  if (NC > L.cells) throw new DaedalaError('too_big', `windslices (node '${node}'): the tunnel would have ${(NC / 1e6).toFixed(1)} million cells, more than ${L.cells / 1e6} million.`, { node, op: 'windslices', hint: 'Use a larger dx or a smaller box.' });
  const per = s.every * s.fps;
  if (Math.abs(per - Math.round(per)) > 1e-6 || Math.round(per) < 1) bad(`every (${s.every} s) is not a whole number of steps at ${s.fps} fps.`, `Use every = k / ${s.fps}.`);
  const gd = s.gridMax.map((v, c) => Math.round((v - s.gridMin[c]) / s.gridDx)), GC = gd[0] * gd[1] * gd[2];
  if (gd.some(d => !(d >= 1))) bad('the grid the slices are resampled onto must be at least a cell along each axis (gridMax above gridMin).');
  if (GC > L.cells) bad(`the grid the slices are resampled onto would have ${(GC / 1e6).toFixed(1)} million cells, more than ${L.cells / 1e6} million.`, 'Use a larger gridDx or a smaller grid.');
  if (GC * (4 * s.slices + 1) > L.values) bad(`the grid's layers would hold ${GC * (4 * s.slices + 1)} values (${4 * s.slices + 1} layers of ${GC} cells), more than ${L.values}.`, 'Use fewer slices, a larger gridDx or a smaller grid.');
  const per0 = Math.round(per), first = Math.round(s.spinup * s.fps), steps = Math.max(first + per0 * (s.slices - 1) + 1, first + Math.round(s.measure * s.fps));
  if (steps > L.steps) bad(`the run would take ${steps} steps (spinup, slices * every and measure, at ${s.fps} fps), more than ${L.steps}.`, 'Use a shorter spinup or measure, fewer slices, a shorter every or a lower fps.');
  const NPR = s.probes.length, n = steps - first;
  if (NPR > L.probes) bad(`${NPR} probes, more than ${L.probes}.`);
  if (NPR * steps > L.records) bad(`the probes would record ${NPR * steps} velocities (${NPR} probes for ${steps} steps), more than ${L.records}.`, 'Use fewer probes or a shorter run.');
  if (NPR && n * n * (NPR + 1) > L.spectrum) bad(`the probes' spectra would take ${n} samples squared times ${NPR + 1}, more than ${L.spectrum}.`, 'Use fewer probes, a shorter measure or a lower fps.');
  for (const p of s.probes) if (!point(p) || p.some((v, c) => !(v > s.min[c] && v < s.max[c]))) bad(`probe ${JSON.stringify(p)?.slice(0, 80)} is not a point [x, y, z] inside the tunnel.`);
  if (!(Array.isArray(s.wake) && s.wake.length === 2 && s.wake.every(point))) bad('wake must be a box [[x0, y0, z0], [x1, y1, z1]].');
  const [NX, NY, NZ] = dims, NU = (NX + 1) * NY * NZ, NV = NX * (NY + 1) * NZ, NW = NX * NY * (NZ + 1), records = NPR * steps;
  const values = runValues({ NC, NU, NV, NW, GC, slices: s.slices, records }), most = limits?.values ?? L.values;
  if (values > most) throw new DaedalaError('over_limit', `windslices (node '${node}'): the run would hold ${values} values (the solver's buffers, the probes' record and the slices), more than the ${most} a node may have.`, { node, op: 'windslices', hint: 'Use a larger dx or gridDx, a smaller box or grid, or fewer slices.' });
  return { dims, NC, per0, first, steps, gd, GC, n, NU, NV, NW, records };
}

// The probes' statistics from their record (rec: a vec4 per probe per step, from step 0), over the n = steps - first steps
// after the spin-up: each component's mean and spread, and the dominant frequency of the component that varies most (the
// peak of a direct Fourier sum, from two cycles over the window up to a quarter of the step rate: null when the window is
// too short to hold one, fewer than 8 steps); and the wake's shedding: the peak of the spectrum of the velocity across the
// stream (z), its power averaged over the probes and over three half-overlapping stretches of the window, each
// Hann-windowed (Welch's method), from three cycles a stretch up to a quarter of the step rate (null when a stretch is too
// short to hold one: fewer than 24 steps after the spin-up). (The wake of a twisted body is turbulent at every frequency, and
// now and then sheds at twice its rate for a while: one stretch's peak can land there, three stretches' average does not.)
export function spectra(rec, at, { first, steps, fps }) {
  const NPR = at.length, n = steps - first, dur = n / fps;
  const series = at.map((_, q) => [0, 1, 2].map(c => Float64Array.from({ length: n }, (_, t) => rec[((t + first) * NPR + q) * 4 + c])));
  const probes = at.map((p, q) => {
    const S = series[q], mean = S.map(a => a.reduce((x, y) => x + y, 0) / n), std = S.map((a, c) => Math.sqrt(a.reduce((x, y) => x + (y - mean[c]) ** 2, 0) / n)), c = std.indexOf(Math.max(...std));
    return { at: p, mean: mean.map(v => +v.toFixed(4)), std: std.map(v => +v.toFixed(4)), component: 'xyz'[c], frequency: n >= 8 ? 0 : null, x: S[c].map(v => v - mean[c]), peak: 0 };
  });
  if (n >= 8) {
    const co = new Float64Array(n), si = new Float64Array(n);
    for (let fq = 2 / dur; fq <= fps / 4; fq += 1 / (8 * dur)) {
      for (let t = 0; t < n; t++) { const ph = 2 * Math.PI * fq * t / fps; co[t] = Math.cos(ph); si[t] = Math.sin(ph); }
      for (const p of probes) { let re = 0, im = 0; for (let t = 0; t < n; t++) { re += p.x[t] * co[t]; im += p.x[t] * si[t]; } const amp = Math.hypot(re, im); if (amp > p.peak) { p.peak = amp; p.frequency = +fq.toFixed(4); } }
    }
  }
  for (const p of probes) { delete p.x; delete p.peak; }
  // (stretches of half the window, a quarter apart: three of them; a stretch needs 12 steps to hold three cycles at a
  // quarter of the step rate)
  const m = Math.floor(n / 2), hop = Math.floor(m / 2);
  if (!NPR || m < 12) return { probes, shedding: null };
  const segDur = m / fps, hann = Float64Array.from({ length: m }, (_, t) => 0.5 - 0.5 * Math.cos(2 * Math.PI * t / (m - 1)));
  const segs = [];
  for (const S of series) for (let a = 0; a + m <= n; a += hop) { const x = S[2].subarray(a, a + m), mu = x.reduce((p, q) => p + q, 0) / m; segs.push(x.map((v, t) => (v - mu) * hann[t])); }
  let best = 0, peak = -1;
  const co = new Float64Array(m), si = new Float64Array(m);
  for (let fq = 3 / segDur; fq <= fps / 4; fq += 1 / (8 * segDur)) {
    for (let t = 0; t < m; t++) { const ph = 2 * Math.PI * fq * t / fps; co[t] = Math.cos(ph); si[t] = Math.sin(ph); }
    let p = 0;
    for (const a of segs) { let re = 0, im = 0; for (let t = 0; t < m; t++) { re += a[t] * co[t]; im += a[t] * si[t]; } p += re * re + im * im; }
    if (p > peak) { peak = p; best = fq; }
  }
  return { probes, shedding: { frequency: best, stretches: segs.length / NPR } };
}

const windslices = {
  name: 'windslices', version: 2, category: 'simulate',
  summary: 'A wind tunnel on the GPU (the smoke solver with inflow) round the solids of a signed-distance volume, its velocity recorded every `every` seconds after `spinup`, resampled onto a grid (field wind: layers vx_k, vy_k, vz_k and curl_k for each slice k).',
  inputs: { min: 1, max: 1, doc: 'A volume field from sdf: the tunnel cells whose centres it puts inside (distance below 0) are solid.' },
  settings: {
    min: vec3('Lower corner of the tunnel (m).'),
    max: vec3('Upper corner of the tunnel (m).'),
    dx: { type: 'number', default: 0.05, min: 1e-3, doc: 'The tunnel\'s cell size (m).' },
    inflow: { type: 'number', default: 2, min: 0.01, doc: 'Speed of the air coming in through the x-min face (m/s).' },
    fps: { type: 'int', default: 30, min: 1, max: 1000, doc: 'Solver steps per second (each split into substeps).' },
    substeps: { type: 'int', default: 2, min: 1, max: 100 },
    iterations: { type: 'int', default: 150, min: 2, max: 10000, doc: 'Pressure (Jacobi) iterations per substep.' },
    spinup: { type: 'number', default: 10, min: 0, max: 3600, doc: 'Seconds run before the first slice, for the wake to form.' },
    slices: { type: 'int', default: 24, min: 1, max: 200, doc: 'How many slices to record.' },
    every: { type: 'number', default: 1 / 6, min: 1e-3, max: 3600, doc: 'Seconds between slices (a whole number of steps).' },
    gridMin: vec3('Lower corner of the grid the slices are resampled onto (m).'),
    gridMax: vec3('Upper corner of that grid (m).'),
    gridDx: { type: 'number', default: 0.08, min: 1e-3, doc: 'That grid\'s cell size (m).' },
    wake: { type: 'array', default: [[0.8, 0.3, -0.7], [3, 2.5, 0.7]], check: (v, key, op, node) => { if (!(v.length === 2 && v.every(point))) throw new DaedalaError('setting_type', `windslices wake (node '${node}'): a box [[x0, y0, z0], [x1, y1, z1]].`, { node, op: op.name }); return v.map(p => p.slice()); }, doc: 'A box [[x0, y0, z0], [x1, y1, z1]] behind the obstacle where the wake\'s statistics are taken.' },
    probes: { type: 'array', default: [], check: (v, key, op, node) => { if (v.length > WIND_LIMITS.probes || !v.every(point)) throw new DaedalaError('setting_type', `windslices probes (node '${node}'): at most ${WIND_LIMITS.probes} points [x, y, z].`, { node, op: op.name }); return v.map(p => p.slice()); }, doc: 'Points [x, y, z] (at most 256) where the velocity is recorded every step after the spin-up: each one\'s mean, spread and dominant frequency, and the wake\'s shedding over them all (detail.windslices.shedding). A spread of points across the wake well behind the obstacle measures the shedding; one point does not.' },
    measure: { type: 'number', default: 0, min: 0, max: 3600, doc: 'Seconds the probes record after the spin-up: the run goes on past the last slice when this is longer (the slices are as without it). The shedding\'s measure needs a long record: about fifteen cycles of it. 0: until the last slice.' },
    base: { type: 'number', default: 0, doc: 'Solid cells below this height are left out of the obstacle\'s measured size (detail.windslices.obstacle): a plinth.' },
  },
  reads: ['volume field with an sdf layer'],
  writes: ["field 'wind': vx_k, vy_k, vz_k, curl_k per slice k (m/s, 1/s), solid", 'detail.windslices'],
  example: "g.windslices('tunnel', obstacleSdf, { min: [-2.5, 0, -2.5], max: [7, 5, 2.5], dx: 0.05, inflow: 2, gridMin: [-1.6, 0, -1.8], gridMax: [5.2, 3.6, 1.8] })",
  pitfalls: ['A box symmetric about the obstacle never sheds: offset the box by a fraction of a cell across the stream.', 'every * fps must be a whole number of steps.', 'The shedding needs at least 24 steps after the spin-up (a probe\'s frequency 8); it is null with fewer. Its measure needs about fifteen cycles.', 'Bounded (WIND_LIMITS): 100 000 steps in all, 256 probes, 16 million cells in the tunnel and in the grid.'],
  check(s, node) { plan(s, node); },
  async cook(ctx, [obst], s) {
    const pl = plan(s, ctx.node, ctx.limits), { dims, NC, per0, first, steps, gd, GC } = pl, [NX, NY, NZ] = dims, dx = s.dx, o = s.min;
    const vf = [...obst.fields.values()].find(f => f.kind === 'volume' && f.layers.has('sdf'));
    if (!vf) ctx.fail('missing_field', 'windslices needs a volume field with an sdf layer (the sdf op\'s output).');
    const sd = createSdf({ data: vf.layer('sdf'), dims: vf.dims, origin: vf.origin, dx: vf.dx });

    // solid cells: where the distance field is negative at the cell centre
    const solid = new Float32Array(NC); let nSolid = 0;
    for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
      if (sd.distanceAt(o[0] + (i + 0.5) * dx, o[1] + (j + 0.5) * dx, o[2] + (k + 0.5) * dx) < 0) { solid[i + NX * (j + NY * k)] = 1; nSolid++; }
    }
    if (!nSolid) ctx.fail('setting_range', 'No tunnel cell is inside the obstacle.', { hint: 'Check the sdf box and the tunnel box overlap, and that dx is fine enough for the shape.' });
    // the obstacle as the wind meets it (above `base`): its width across the stream, its height and its frontal area
    const front = new Uint8Array(NY * NZ); let k0 = Infinity, k1 = -Infinity, j0 = Infinity, j1 = -Infinity;
    for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) {
      if (o[1] + (j + 0.5) * dx < s.base) continue;
      for (let i = 0; i < NX; i++) if (solid[i + NX * (j + NY * k)]) { front[j + NY * k] = 1; k0 = Math.min(k0, k); k1 = Math.max(k1, k); j0 = Math.min(j0, j); j1 = Math.max(j1, j); break; }
    }
    const obstacle = { width: +((k1 - k0 + 1) * dx).toFixed(4), height: +((j1 - j0 + 1) * dx).toFixed(4), top: +(o[1] + (j1 + 1) * dx).toFixed(4), frontalArea: +(front.reduce((a, b) => a + b, 0) * dx * dx).toFixed(4) };

    const probes = s.probes.map(p => p.map((v, c) => (v - o[c]) / dx));
    const gpu = await ctx.gpu();
    // (each of the solver's buffers within what one storage buffer of this GPU may hold: 128 MiB unless it allows more)
    const lim = gpu.device?.limits ?? {}, B = Math.min(lim.maxStorageBufferBindingSize ?? 2 ** 27, lim.maxBufferSize ?? 2 ** 28);
    if (largestBuffer(pl) > B) ctx.fail('too_big', `The tunnel's buffers would be up to ${largestBuffer(pl)} bytes; this GPU holds at most ${B} in one.`, { hint: 'Use a larger dx, a smaller box, or fewer probes or steps.' });
    const sim = createSmoke(gpu.renderer, {
      nx: NX, ny: NY, nz: NZ, dx, origin: o, solid, inflow: s.inflow, u: new Float32Array((NX + 1) * NY * NZ).fill(s.inflow),
      buoyancy: 0, weight: 0, openTop: true, iterations: s.iterations, probes, probeFrames: probes.length ? steps : 0,
    });

    // the grid the page reads: cell centres
    const [GX, GY, GZ] = gd, h = s.gridDx;
    const field = new Field({ kind: 'volume', dims: gd, origin: s.gridMin, dx: h });
    const gsolid = new Float32Array(GC);
    for (let k = 0; k < GZ; k++) for (let j = 0; j < GY; j++) for (let i = 0; i < GX; i++) gsolid[i + GX * (j + GY * k)] = sd.distanceAt(s.gridMin[0] + (i + 0.5) * h, s.gridMin[1] + (j + 0.5) * h, s.gridMin[2] + (k + 0.5) * h) < 0 ? 1 : 0;
    field.setLayer('solid', gsolid);
    const W = s.wake, U = s.inflow, stats = [], times = [];
    let last = null;
    const t0 = performance.now();
    for (let f = 0; f < steps; f++) {
      sim.step(1 / s.fps, s.substeps);
      sim.recordProbe(f);
      if (f % 10 === 9) await gpu.device.queue.onSubmittedWorkDone();
      const k = f - first;
      if (k < 0 || k % per0 || k / per0 >= s.slices) continue;
      const slice = k / per0, snap = await sim.readVelocity();
      last = snap; times.push(+((f + 1) / s.fps).toFixed(6));
      const vx = new Float32Array(GC), vy = new Float32Array(GC), vz = new Float32Array(GC), curl = new Float32Array(GC);
      for (let kk = 0; kk < GZ; kk++) for (let j = 0; j < GY; j++) for (let i = 0; i < GX; i++) {
        const c = i + GX * (j + GY * kk);
        if (gsolid[c]) continue;
        const v = sim.velocityAt(snap, s.gridMin[0] + (i + 0.5) * h, s.gridMin[1] + (j + 0.5) * h, s.gridMin[2] + (kk + 0.5) * h);
        if (!v.every(Number.isFinite)) ctx.fail('sim_diverged', `The air's velocity became ${v} in slice ${slice}.`, { hint: 'Use more substeps or a larger dx.' });
        vx[c] = v[0]; vy[c] = v[1]; vz[c] = v[2];
      }
      // the vorticity: the length of the curl, central differences between the grid's cells (one-sided at its faces)
      const at = (a, i, j, k2) => a[Math.min(GX - 1, Math.max(0, i)) + GX * (Math.min(GY - 1, Math.max(0, j)) + GY * Math.min(GZ - 1, Math.max(0, k2)))];
      const d = (a, i, j, k2, ax) => { const n = gd[ax], q = [i, j, k2][ax], lo = Math.max(0, q - 1), hi = Math.min(n - 1, q + 1); const A = [i, j, k2], B = [i, j, k2]; A[ax] = hi; B[ax] = lo; return (at(a, ...A) - at(a, ...B)) / ((hi - lo) * h || 1); };
      let rev = 0, nf = 0, wn = 0, deficit = 0, wsq = 0, vsq = 0, maxDev = 0; const cs = new Float32Array(GC);
      for (let kk = 0; kk < GZ; kk++) for (let j = 0; j < GY; j++) for (let i = 0; i < GX; i++) {
        const c = i + GX * (j + GY * kk);
        if (gsolid[c]) continue;
        curl[c] = Math.hypot(d(vz, i, j, kk, 1) - d(vy, i, j, kk, 2), d(vx, i, j, kk, 2) - d(vz, i, j, kk, 0), d(vy, i, j, kk, 0) - d(vx, i, j, kk, 1));
        const x = s.gridMin[0] + (i + 0.5) * h, y = s.gridMin[1] + (j + 0.5) * h, z = s.gridMin[2] + (kk + 0.5) * h;
        nf++; if (vx[c] < 0) rev++; maxDev = Math.max(maxDev, Math.hypot(vx[c] - U, vy[c], vz[c])); cs[nf - 1] = curl[c];
        if (x >= W[0][0] && x <= W[1][0] && y >= W[0][1] && y <= W[1][1] && z >= W[0][2] && z <= W[1][2]) { wn++; deficit += U - vx[c]; wsq += vz[c] ** 2; vsq += vy[c] ** 2; }
      }
      const csn = cs.subarray(0, nf).sort();
      const tag = String(slice).padStart(2, '0');
      field.setLayer(`vx_${tag}`, vx); field.setLayer(`vy_${tag}`, vy); field.setLayer(`vz_${tag}`, vz); field.setLayer(`curl_${tag}`, curl);
      const r = x => +x.toPrecision(5);
      stats.push({ wakeDeficit: r(deficit / Math.max(wn, 1) / U), wakeSideways: r(Math.sqrt(wsq / Math.max(wn, 1)) / U), wakeVertical: r(Math.sqrt(vsq / Math.max(wn, 1)) / U), reversed: r(rev / nf), maxDeviation: r(maxDev / U), curlP99: r(csn[Math.floor(csn.length * 0.99)]), curlMax: r(csn[csn.length - 1]) });
    }
    const seconds = (performance.now() - t0) / 1000;

    // what goes in and out of the box (last slice): in at x-min, out at x-max and through the open top
    const iu = (i, j, k) => i + (NX + 1) * (j + NY * k), iv = (i, j, k) => i + NX * (j + (NY + 1) * k), iw = (i, j, k) => i + NX * (j + NY * k);
    let qin = 0, qout = 0, qtop = 0, maxDiv = 0, sumDiv = 0, nFluid = 0;
    for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) { qin += last.u[iu(0, j, k)]; qout += last.u[iu(NX, j, k)]; }
    for (let k = 0; k < NZ; k++) for (let i = 0; i < NX; i++) qtop += last.v[iv(i, NY, k)];
    for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
      if (solid[i + NX * (j + NY * k)]) continue;
      const dv = Math.abs(last.u[iu(i + 1, j, k)] - last.u[iu(i, j, k)] + last.v[iv(i, j + 1, k)] - last.v[iv(i, j, k)] + last.w[iw(i, j, k + 1)] - last.w[iw(i, j, k)]) / dx;
      maxDiv = Math.max(maxDiv, dv); sumDiv += dv; nFluid++;
    }
    const A = dx * dx;
    // the probes, after the spin-up (spectra above)
    let probeOut = [], shedding = null;
    if (probes.length) {
      const r = spectra(await sim.readProbes(), s.probes, { first, steps, fps: s.fps });
      probeOut = r.probes;
      if (r.shedding) {
        const best = r.shedding.frequency;
        shedding = { frequency: +best.toFixed(4), strouhal: +(best * obstacle.width / s.inflow).toFixed(4), probes: probes.length, window: [+(first / s.fps).toFixed(3), +(steps / s.fps).toFixed(3)], stretches: r.shedding.stretches };
      }
    }
    const avg = k => +(stats.reduce((a, x) => a + x[k], 0) / stats.length).toPrecision(5);
    const g = new Geometry();
    g.fields.set('wind', field);
    g.detail.windslices = {
      dims, dx, cells: NC, solid: nSolid, obstacle, grid: { dims: gd, origin: s.gridMin, dx: h }, inflow: U, slices: s.slices, every: s.every, times,
      seconds: steps / s.fps, solveSeconds: +seconds.toFixed(2),
      flux: { in: +(qin * A).toPrecision(6), out: +(qout * A).toPrecision(6), top: +(qtop * A).toPrecision(6), balance: +((qout + qtop) / qin).toPrecision(6) },
      divergence: { max: +maxDiv.toPrecision(4), mean: +(sumDiv / nFluid).toPrecision(4), meanCells: +(sumDiv / nFluid * dx / U).toPrecision(4) },
      wake: { deficit: avg('wakeDeficit'), sideways: avg('wakeSideways'), vertical: avg('wakeVertical'), reversed: avg('reversed'), curlP99: avg('curlP99') },
      stats, probes: probeOut, shedding,
    };
    return g;
  },
};

export default definePlugin({
  name: 'windtunnel', version: '0.1.0',
  description: 'The wind example\'s own op: a wind tunnel whose velocity is recorded in time slices for a page to play in a loop',
  requires: { daedala: '>=0.1.0-0' },
  ops: [windslices],
});
