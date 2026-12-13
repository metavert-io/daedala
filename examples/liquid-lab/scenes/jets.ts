// Jets: two nozzles shoot water across the tank into a pool 0.25 m deep; their streams arc over, land and stir it. The liquid
// op's jets (each adds the volume that flows through its disc, pushed out of a short moving solid as a hose pushes its
// water). jetSpeed sets both.
// - In the air the stream has no pressure to bend it: the near nozzle's water falls on the parabola its speed and angle give,
//   y = y0 + d tan(a) - g d^2 / (2 vx^2), d the distance out from the nozzle (mean within 2 cm, spread under 5 cm over a
//   stream 12 cm across, three cells: coarse, so it frays).
// - What the jets add is all there: the particles at the end are those at the start and every one the jets put in.
//
//   daedala test scenes/jets.ts            daedala params set jetSpeed=4
import { graph } from 'daedala';
import { TANK, JETS } from './lib.ts';
import { tankDx } from './tank.ts';

export const jetSpeed = (g: any) => g.param('jetSpeed', { type: 'number', default: 3, min: 1, max: 5, step: 0.1, doc: 'm/s: how fast both jets leave their nozzles' });

export function buildJets(g: any) {
  return g.once('jets', () => {
    const dx = tankDx(g), S = jetSpeed(g), [LX, LY, LZ] = TANK.size;
    const jets = g.liquid('jets', [], {
      min: [0, 0, 0], max: [LX, LY, LZ], dx, seconds: JETS.seconds, fps: 30, substeps: 2, maxSubsteps: 16, track: true,
      fills: [{ min: [0, 0, 0], max: [LX, JETS.pool, LZ] }],
      jets: JETS.nozzles.map(n => ({ at: n.at, velocity: n.dir.map(c => +(c * S).toFixed(5)), radius: n.radius })),
    });
    // the near nozzle's stream in the air (clear of the nozzle, of the landing and of the pool) against its parabola
    const n = JETS.nozzles[0], vx = n.dir[0] * S, vy = n.dir[1] * S;
    const arc = g.wrangle('near_stream', jets, {
      reads: ['P'], params: { x0: n.at[0], y0: n.at[1], z0: n.at[2], slope: vy / vx, curve: 9.81 / (2 * vx * vx), pool: JETS.pool },
      code: ({ n, P, params: q, detail }: any) => {
        let s = 0, s2 = 0, m = 0;
        for (let i = 0; i < n; i++) {
          const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2], d = x - q.x0;
          if (d < 0.12 || y < q.pool + 0.2 || Math.abs(z - q.z0) > 0.25) continue;
          const dev = y - (q.y0 + q.slope * d - q.curve * d * d);
          if (Math.abs(dev) > 0.3) continue;   // (splashes off the landing, not the stream)
          s += dev; s2 += dev * dev; m++;
        }
        detail.stream = { count: m, mean: s / Math.max(m, 1), rms: Math.sqrt(s2 / Math.max(m, 1)) };
      },
    });
    return { jets, arc };
  });
}

export default graph('jets', g => {
  const { jets, arc } = buildJets(g);
  const S = jetSpeed(g), Vp = tankDx(g) ** 3 / 8, added = Math.round(JETS.nozzles.reduce((a, n) => a + Math.PI * n.radius ** 2 * S * JETS.seconds, 0) / Vp);
  g.assert('falls_on_the_parabola', arc, { expect: ['detail.stream.count > 300', 'abs(detail.stream.mean) < 0.02', 'detail.stream.rms < 0.05'], values: ['detail.stream'] });
  g.assert('keeps_what_the_jets_add', jets, { expect: ['detail.liquid.left == 0', `approx(detail.liquid.particles - detail.liquid.series[0].particles, ${added}, 0.01)`], values: ['detail.liquid.particles - detail.liquid.series[0].particles', `${added}`] });
  g.output(jets);
});
