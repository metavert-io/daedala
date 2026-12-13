// Water pouring over a brink: the flow over the edge equals the flow into the channel once it is steady (volume kept).
// A channel 0.3 m wide between walls falls 1 % to a step 0.3 m high at x = 0.4 and pours onto a floor that drains. A spring
// at the top gives Q = 3 l/s. Once steady, the shallow op's spill points lie along the brink only (one per cell across the
// channel) and their q * dx add up to Q; the depth in the last cell before the brink is the critical depth (q^2 / g)^(1/3)
// = 21.7 mm for q = 0.01 m^2/s (where the flow turns critical; at the very edge, a free overfall's brink depth is about
// 0.715 of it, but the cell's centre lies half a cell upstream).
// Measured 2026-12-12: flow over the brink 2.9962 l/s (0.13 % short of Q), drained 2.9996 l/s, depth at the brink 21.9 mm.
import { graph } from 'daedala';

export default graph('spill-brink', g => {
  const channel = g.heightfield('channel', { size: [2, 0.5], dx: 0.025, layers: { height: '(abs(z) > 0.15) * 0.5 + (x < 0.4) * (0.3 - 0.01 * x)', drains: 'x > 0.85' } });
  const flow = g.shallow('flow', channel, { seconds: 25, manning: 0.02, sources: [{ at: [-0.85, 0], radius: 0.1, flow: 0.003 }], drain: { layer: 'drains' }, spill: { drop: 0.1 } });
  g.assert('flow_over_the_brink', flow, { expect: ['approx(detail.shallow.spill.flow, 0.003, 0.02)', 'detail.shallow.spill.points == 12', 'approx(detail.shallow.drainRate, 0.003, 0.02)'], values: ['detail.shallow.spill.flow', 'detail.shallow.spill.points', 'detail.shallow.drainRate'] });
  g.assert('brink_depth', flow, { expect: ['approx(point.depth.mean, 0.0217, 0.1)'], values: ['point.depth.mean', 'point.speed.mean', 'point.q.mean'] });
});
