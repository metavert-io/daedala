// The wind tunnel: air in at x-min at the wind speed, out at x-max and through the open top, round the sculpture and plinth
// (their signed-distance volume makes the solid cells). Daedala's smoke solver, run by this example's own op windslices
// (plugins/windtunnel.js), which records the velocity in time slices once the wake has formed: the page plays them in a loop.
// The box is a fifth of a cell off centre across the stream, or the wake would never start to swing.
//   daedala test scenes/tunnel.ts
//   daedala params set wind=3 cell=0.04      (then daedala bake)
import { graph } from 'daedala';
import { buildSdf, PLINTH } from './sculpture.ts';

// The grid the page reads (m), and the loop: slices every `every` metres of air travel, the last `fade` cross-faded into the
// ones recorded just before the loop starts (so it plays round without a jump). After the spin-up the probes record
// `measure` metres of air travel (the run goes on past the last slice for them).
export const GRID = { min: [-1.6, 0, -1.8], max: [5.2, 3.6, 1.8], dx: 0.1 };
export const LOOP = { slices: 20, fade: 5, travel: 0.4, spinup: 20, measure: 60 };
// where the wake is measured, and the probes that measure its shedding: a spread across the far wake, two and three and a
// half metres downstream, from the plinth to the upper loop, either side of the middle (one probe alone is no measure of it)
export const WAKE = [[0.8, 0.3, -0.7], [3, 2.5, 0.7]];
export const WAKE_PROBES = [2.5, 3.5].flatMap(x => [1, 1.5, 1.9].flatMap(y => [-0.7, -0.4, -0.2, 0, 0.2, 0.4, 0.7].map(z => [x, y, z])));

export function buildTunnel(g: any) {
  return g.once('tunnel', () => {
    const wind = g.param('wind', { type: 'number', default: 2, min: 0.5, max: 8, step: 0.1, doc: 'Wind speed in the tunnel (m/s). The flow keeps its shape and plays faster; the page scales its own wind slider from it.' });
    const cell = g.param('cell', { type: 'number', default: 0.04, min: 0.035, max: 0.1, step: 0.005, doc: 'The tunnel\'s cell size (m): finer resolves smaller eddies in the wake (0.035 is the finest whose buffers fit a GPU\'s default limits). Time grows about as 1 / cell^4 (0.04: 3.7 million cells, two to three minutes on an M-series GPU; 0.05: 1.9 million cells, about a minute, a smoother wake).' });
    // six steps between slices; substeps so the air moves at most a cell a substep
    const every = LOOP.travel / wind, fps = Math.round(6 / every), substeps = Math.max(2, Math.ceil(wind / (fps * cell) / 1.0));
    return g.windslices('tunnel', buildSdf(g), {
      min: [-2.5, 0, -2.5 + cell / 5], max: [7, 5, 2.5 + cell / 5], dx: cell, inflow: wind, fps, substeps, iterations: 80,
      spinup: LOOP.spinup / wind, slices: LOOP.slices + LOOP.fade, every: 6 / fps,
      gridMin: GRID.min, gridMax: GRID.max, gridDx: GRID.dx, wake: WAKE, probes: WAKE_PROBES, measure: LOOP.measure / wind, base: PLINTH.height + 0.02,
    });
  });
}

export default graph('tunnel', g => {
  const tunnel = buildTunnel(g);
  const d = 'detail.windslices';
  // what comes in goes out (through the outlet and the open top): the solver keeps the air's volume
  g.assert('air_is_kept', tunnel, { expect: [`within(${d}.flux.balance, 1, 0.02)`, `${d}.divergence.meanCells < 0.01`], values: [`${d}.flux.balance`, `${d}.divergence.meanCells`, `${d}.divergence.max`] });
  // a wake: slower air behind the sculpture, some of it turned back, swinging sideways and up and down
  g.assert('wake_forms', tunnel, { expect: [`within(${d}.wake.deficit, 0.45, 0.3)`, `${d}.wake.reversed > 0.002`, `${d}.wake.sideways > 0.05`, `${d}.wake.vertical > 0.05`], values: [`${d}.wake.deficit`, `${d}.wake.reversed`, `${d}.wake.sideways`, `${d}.wake.vertical`, `${d}.wake.curlP99`] });
  // it sheds: the wake swings across the stream at a bluff body's Strouhal number, f * width / wind about 0.2 (0.1 to 0.3),
  // the width the sculpture's across the stream (f the peak of the spectrum across the wake, averaged over the probes and
  // three stretches of the 30 s after the spin-up)
  g.assert('wake_sheds', tunnel, { expect: [`within(${d}.shedding.strouhal, 0.2, 0.1)`], values: [`${d}.shedding`, `${d}.obstacle.width`, `${d}.solveSeconds`] });
  g.output(tunnel);
});
