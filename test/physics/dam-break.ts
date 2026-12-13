// Dam break onto a dry bed, against Ritter's exact solution (1892).
// Water of depth h0 = 1 m held at x < 0 is released at t = 0 over a flat, frictionless, dry bed. With c0 = sqrt(g h0) = 3.132 m/s,
// for -c0 t <= x <= 2 c0 t:   h = (2 c0 - x / t)^2 / (9 g),   u = 2/3 (x / t + c0).
// At t = 1 s: at x = 0, h = 4/9 h0 = 0.4444 m and u = 2.088 m/s (both constant in time there); at x = -2, h = 0.7735, u = 0.755;
// at x = 3, h = 0.1207, u = 4.088. The depth falls to 1 cm at x = 5.324 m (the edge of the front).
// The channel is 20 m long and four cells wide; its end walls are 10 m away, beyond where the waves reach in 1 s.
//
// Measured 2026-12-11 (second order, dx 0.05): x = 0: 0.4464 m, 2.079 m/s; x = -2: 0.7754, 0.748; x = 3: 0.1230, 4.067; the 1 cm
// front at 5.08 m. Its error is 0.50 m at dx 0.1, 0.24 at 0.05 and about 0.06 at 0.025. The original first-order scheme gives
// 0.4589 m, 2.006 m/s at x = 0 and puts the 1 cm front at 4.3 m. The exact tip is a parabolic wedge, so where it passes 1 mm
// (5.97 m) is not checked: thin points like that converge very slowly in any scheme (5.18, 5.26, 5.39, 5.53 m for a first-order
// HLL scheme as the cells halve from 0.05 to 0.00625).
import { graph } from 'daedala';

export default graph('dam-break', g => {
  const tank = (name: string, dx: number) => g.heightfield(name, { size: [20, 4 * dx], dx, layers: { height: 0, water: 'x < 0' } });
  const flow = g.shallow('flow', tank('tank', 0.05), { seconds: 1, fps: 60, manning: 0 });
  const at = (name: string, src: any, x: number) => g.sample(name, src, { positions: [[x, 0]], layers: ['water', 'u'] });
  g.assert('at_the_dam', at('x0', flow, 0), { expect: ['approx(point.water.mean, 0.4444, 0.01)', 'approx(point.u.mean, 2.088, 0.01)'], values: ['point.water.mean', 'point.u.mean'] });
  g.assert('upstream', at('xm2', flow, -2), { expect: ['approx(point.water.mean, 0.7735, 0.01)', 'approx(point.u.mean, 0.755, 0.02)'], values: ['point.water.mean', 'point.u.mean'] });
  g.assert('downstream', at('x3', flow, 3), { expect: ['approx(point.water.mean, 0.1207, 0.02)', 'approx(point.u.mean, 4.088, 0.01)'], values: ['point.water.mean', 'point.u.mean'] });
  g.assert('water_kept', flow, { expect: 'approx(detail.shallow.volume, 10 * 0.2, 1e-5)', values: ['detail.shallow.volume', 'detail.shallow.substeps'] });

  // the edge of the front (1 cm deep), and that its error more than halves when the cells halve
  const line = (name: string, src: any) => g.sample(name, src, { line: { from: [-9.95, 0], to: [9.95, 0], count: 1991 }, layers: ['water'] });
  const coarse = g.shallow('flow_coarse', tank('tank_coarse', 0.1), { seconds: 1, fps: 60, manning: 0 });
  const both = g.merge('lines', [line('line_coarse', coarse), line('line_fine', flow)]);   // points 0..1990 coarse, then fine
  const fronts = g.wrangle('fronts', both, {
    reads: ['P', 'water'],
    code: ({ n, P, water, detail }) => {
      const front = (from: number) => { let x = -10; for (let i = from; i < from + n / 2; i++) if (water[i] > 0.01) x = P[i * 3]; return x; };
      detail.coarse = front(0); detail.fine = front(n / 2);
      detail.ratio = Math.abs(detail.fine - 5.324) / Math.abs(detail.coarse - 5.324);
    },
  });
  g.assert('front', fronts, { expect: 'within(detail.fine, 5.324, 0.3)', values: ['detail.fine'] });
  g.assert('front_converges', fronts, { expect: 'detail.ratio < 0.6', values: ['detail.coarse', 'detail.fine', 'detail.ratio'] });

  // the original first-order scheme still runs, within its own (wider) accuracy
  const flow1 = g.shallow('flow_order1', tank('tank1', 0.05), { seconds: 1, fps: 60, manning: 0, order: 1 });
  g.assert('order1_at_the_dam', at('x0_order1', flow1, 0), { expect: ['approx(point.water.mean, 0.4444, 0.05)', 'approx(point.u.mean, 2.088, 0.05)'], values: ['point.water.mean', 'point.u.mean'] });
});
