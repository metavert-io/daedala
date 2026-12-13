// A jet (the liquid op): water leaves a nozzle 10 cm across at (0.2, 0.5) at 2.5 m/s up and 2.5 m/s along. In the air the
// stream has no pressure to bend it: it falls on the parabola y = 0.5 + d - g d^2 / (2 * 2.5^2), d = x - 0.2, its top 0.819 m
// at x = 0.837, and lands at x = 1.858.
// The nozzle is a short solid moving at the jet's velocity (a hose pushes its water out; still air behind a bare disc would
// pull back on the stream and slow it by about 2 cm/s).
// Measured 2026-12-12 (dx 0.025, 7378 stream particles): mean height off the parabola +4 mm (RMS 26 mm over a stream 100 mm
// across), top of the stream's centre 0.822 m, speed along 2.506 m/s.
import { graph } from 'daedala';

export default graph('liquid-jet', g => {
  const jet = g.liquid('jet', [], { min: [0, 0, -0.3], max: [2.6, 1.2, 0.3], dx: 0.025, seconds: 1.2, fps: 30, substeps: 2, jets: [{ at: [0.2, 0.5, 0], velocity: [2.5, 2.5, 0], radius: 0.05 }] });
  const arc = g.wrangle('arc', jet, {
    reads: ['P', 'v'],
    code: ({ n, P, v, detail }) => {
      let s = 0, s2 = 0, m = 0, vx = 0, top = -1, topY = -1;
      for (let i = 0; i < n; i++) {
        const x = P[i * 3], y = P[i * 3 + 1], d = x - 0.2;
        if (y < 0.25 || x < 0.3 || x > 1.6) continue;   // the stream in the air, clear of the nozzle and of the landing
        const dev = y - (0.5 + d - 9.81 * d * d / (2 * 2.5 * 2.5));
        s += dev; s2 += dev * dev; m++; vx += v[i * 3];
        if (Math.abs(x - 0.837) < 0.02 && Math.abs(P[i * 3 + 2]) < 0.02) { top++; topY += y; }
      }
      detail.count = m; detail.mean = s / Math.max(m, 1); detail.rms = Math.sqrt(s2 / Math.max(m, 1)); detail.vx = vx / Math.max(m, 1); detail.top = top > 0 ? (topY + 1) / (top + 1) : 0;
    },
  });
  g.assert('falls_on_the_parabola', arc, { expect: ['detail.count > 500', 'abs(detail.mean) < 0.01', 'detail.rms < 0.04', 'approx(detail.vx, 2.5, 0.03)', 'within(detail.top, 0.819, 0.02)'], values: ['detail.count', 'detail.mean', 'detail.rms', 'detail.vx', 'detail.top'] });
});
