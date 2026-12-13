// The collapse: the grains held in the figure's shape until the front reaches them, then dry sand under Daedala's MPM
// solver (sand friction, Coulomb floor friction 1 so grains stop where they land), blown along +x by a gust with turbulence
// that fades near the ground, so the light grains drift downwind and the rest pile up round the figure's seat.
// Then the checks: no grain lost, the sand at rest at the end, its pile no steeper than sand stands, every grain left its
// place, the cloud's drift downwind, the walls never reached, and grains still held never moved.
//
//   daedala test scenes/collapse.ts
//   daedala render scenes/collapse.ts collapse --view persp --frame 30
import { graph } from 'daedala';
import { buildGrains } from './grains.ts';
import { BOX, FPS, BAKE_FPS, RELEASE_START, SETTLE } from './lib.ts';

const WAVE = Math.sqrt(900 + 4 * 500 / 3);   // the sand's fastest wave (m/s; K and G of the solver's sand)

export function buildCollapse(g: any) {
  return g.once('collapse', () => {
    const { figure, grains, timed, spacing, sweep } = buildGrains(g);
    const gust = g.param('gust', { type: 'number', default: 3.8, min: 0, max: 6, step: 0.1, doc: 'Mean speed of the gust along +x (m/s).' });
    const turbulence = g.param('turbulence', { type: 'number', default: 2.6, min: 0, max: 6, step: 0.1, doc: 'Strength of the eddies in the gust (m/s).' });
    const dx = spacing * 2, seconds = RELEASE_START + sweep + SETTLE;
    const substeps = Math.ceil(WAVE / (0.38 * dx * FPS));   // the solver's limit is 0.4 of a cell per substep
    const collapse = g.mpm('collapse', timed, {
      min: BOX.min, max: BOX.max, dx, seconds, fps: FPS, substeps, bakeFps: BAKE_FPS, floorFriction: 1,
      // eddies a little under a metre across; none within 6 cm of the ground, full from 45 cm (the pile is spared); blowing
      // until a second after the last grain has let go, fading in and out over 0.75 s
      wind: { velocity: [gust, 0.4, 0], turbulence, scale: 0.75, groundFade: [0.06, 0.45], start: 0, end: RELEASE_START + sweep + 1.0, ramp: 0.75 },
    });
    // what the run did, measured over its frames against the rest pose
    const pile = g.generate('pile', [timed, collapse], {
      params: { floorCell: 0.04 },
      code: ({ input, params: p, detail }: any) => {
        const rest = input(1), sim = input(2).geo, n = rest.n, R = rest.P, rel = rest.attr('release');
        const fr = sim.frames, F = fr.times.length, A = fr.attribs.get('P').data, last = A.subarray((F - 1) * n * 3, F * n * 3);
        // held grains never moved: at each frame, the largest displacement of grains whose release is still to come
        let heldMax = 0, heldCount = 0;
        for (let f = 1; f < F; f++) {
          const t = fr.times[f], o = f * n * 3;
          for (let i = 0; i < n; i++) if (rel[i] > t + 1e-3) { heldCount++; heldMax = Math.max(heldMax, Math.hypot(A[o + i * 3] - R[i * 3], A[o + i * 3 + 1] - R[i * 3 + 1], A[o + i * 3 + 2] - R[i * 3 + 2])); }
        }
        // the end: moved share, drift downwind, how much still stands high, the reach, speed over the last frame
        let moved = 0, drift = 0, high = 0, xmax = -Infinity, zmax = 0, ymax = 0, speed = 0;
        const prev = A.subarray((F - 2) * n * 3, (F - 1) * n * 3), dt = fr.times[F - 1] - fr.times[F - 2];
        for (let i = 0; i < n; i++) {
          const x = last[i * 3], y = last[i * 3 + 1], z = last[i * 3 + 2];
          if (Math.hypot(x - R[i * 3], y - R[i * 3 + 1], z - R[i * 3 + 2]) > 0.05) moved++;
          drift += x - R[i * 3]; if (y > 0.3) high++;
          xmax = Math.max(xmax, x); zmax = Math.max(zmax, Math.abs(z)); ymax = Math.max(ymax, y);
          speed += Math.hypot(x - prev[i * 3], y - prev[i * 3 + 1], z - prev[i * 3 + 2]) / dt;
        }
        // the pile's surface: the highest grain over each floor cell, and its slopes between neighbouring cells (the 95th
        // percentile, over cells with sand on both sides); dry sand stands at its friction angle (the solver's sand: tan 32 deg)
        const c = p.floorCell, x0 = -2, z0 = -2, W = Math.ceil(8 / c), D = Math.ceil(4 / c), top = new Float32Array(W * D).fill(-1);
        for (let i = 0; i < n; i++) {
          const a = Math.floor((last[i * 3] - x0) / c), b = Math.floor((last[i * 3 + 2] - z0) / c);
          if (a >= 0 && a < W && b >= 0 && b < D) top[b * W + a] = Math.max(top[b * W + a], last[i * 3 + 1]);
        }
        const slopes: number[] = [];
        for (let b = 1; b < D - 1; b++) for (let a = 1; a < W - 1; a++) {
          const h = top[b * W + a]; if (h < 0.05) continue;
          const l = top[b * W + a - 1], r = top[b * W + a + 1], d = top[(b - 1) * W + a], u = top[(b + 1) * W + a];
          if (l < 0 || r < 0 || d < 0 || u < 0) continue;
          slopes.push(Math.hypot((r - l) / (2 * c), (u - d) / (2 * c)));
        }
        slopes.sort((a, b) => a - b);
        detail.sand = {
          grains: n, frames: F, heldChecks: heldCount, heldMaxMove: heldMax,
          moved: moved / n, drift: drift / n, standing: high / n, reachX: xmax, reachZ: zmax, pileTop: ymax,
          meanSpeed: speed / n, slope95: slopes.length ? slopes[Math.floor(slopes.length * 0.95)] : 0, slopeCells: slopes.length,
        };
        return { P: last, attribs: { release: { type: 'f32', data: rel } } };
      },
    });
    return { figure, grains, timed, collapse, pile, gust, sweep, seconds, substeps, dx };
  });
}

export default graph('collapse', g => {
  const { collapse, pile, timed, seconds } = buildCollapse(g);
  // mass: MPM particles carry equal mass, so every grain still alive at the end is the mass kept
  g.assert('mass_kept', collapse, { expect: ['detail.mpm.alive == points', `frames.count == ${Math.round(seconds * BAKE_FPS) + 1}`], values: ['points', 'detail.mpm.alive', 'frames.count', 'detail.mpm.substeps'] });
  // the release: grains whose time has not come stay exactly where they were put
  g.assert('held_until_released', pile, { expect: ['detail.sand.heldChecks > 100000', 'detail.sand.heldMaxMove < 1e-4'], values: ['detail.sand.heldChecks', 'detail.sand.heldMaxMove'] });
  // the end: everything let go and fell; the sand has come to rest, lower than sand can stand, and downwind of where it was
  g.assert('figure_gone', pile, { expect: ['detail.sand.moved > 0.9', 'detail.sand.standing < 0.02', 'detail.sand.pileTop < 0.45'], values: ['detail.sand.moved', 'detail.sand.standing', 'detail.sand.pileTop'] });
  g.assert('at_rest', pile, { expect: ['detail.sand.meanSpeed < 0.05'], values: ['detail.sand.meanSpeed'] });
  g.assert('pile_at_repose', pile, { expect: ['detail.sand.slope95 < 0.9', 'detail.sand.slopeCells > 100'], values: ['detail.sand.slope95', 'detail.sand.slopeCells'] });
  g.assert('blown_downwind', pile, {
    expect: ['detail.sand.drift > 0.1', `detail.sand.reachX < ${BOX.max[0] - 0.2}`, `detail.sand.reachZ < ${BOX.max[2] - 0.2}`],
    values: ['detail.sand.drift', 'detail.sand.reachX', 'detail.sand.reachZ'],
  });
  g.assert('grain_count', timed, { expect: 'points > 30000', values: ['points'] });
  g.output(collapse, pile);
});
