// Ropes in the weather (the rope op) against known answers.
// Catenary: a static 10.5 mm rope (71 g/m, EA 28 kN) 5% longer than its 30 m span hangs as the elastic catenary: it
// stretches by its mean tension over EA (0.08 %) and hangs as an inextensible chain of that length, sagging 4.2111 m
// (inextensible: 4.1791 m).
// Wind: a rope hanging from one anchor in a 10 m/s wind leans, by the cross-flow principle (the drag across the rope only:
// 1/2 rho cn d (V cos th)^2 against m g sin th, rho 1.25, cn 1.2), to th = 40.631 degrees from the vertical.
// Rime: cloud with 0.3 g/m^3 of supercooled water in a 12 m/s wind across the rope, at -6 C, for two hours: Makkonen's
// E w V t over Macklin's density (374 kg/m^3), with E = 0.6: a vane 4.161 cm long pointing into the wind (+4 % as the
// vane widens while it grows).
// Measured 2026-12-13: sag 4.2246 (a 0.25 m segment chain, 30 s settled; a millimetre a second of XPBD jitter stays), lean 40.614, rime 4.354 cm pointing -x.
import { graph } from 'daedala';

export default graph('rope', g => {
  const span = g.rope('catenary', g.line('span', { from: [-15, 10, 0], to: [15, 10, 0] }), { slack: 0.05, segment: 0.25, damping: 3, seconds: 30 });
  g.assert('catenary_sag', span, { expect: ['within(10 - bbox.min.y, 4.2111, 0.03)', 'point.v.maxLength < 5e-3'], values: ['10 - bbox.min.y', 'point.v.maxLength'] });

  const hung = g.rope('in_the_wind', g.line('hanging', { from: [0, 2, 0], to: [0, 0, 0] }), { free: true, segment: 0.05, damping: 1, wind: [10, 0, 0], seconds: 20 });
  const lean = g.wrangle('lean', hung, { reads: ['P'], code: ({ n, P, detail }) => { const m = Math.floor(n / 2); detail.lean = Math.atan2(P[(m + 1) * 3] - P[m * 3], P[m * 3 + 1] - P[(m + 1) * 3 + 1]) * 180 / Math.PI; } });
  g.assert('wind_lean', lean, { expect: 'within(detail.lean, 40.631, 0.3)', values: ['detail.lean'] });

  const rimed = g.rope('rimed', g.line('across', { from: [0, 5, -10], to: [0, 5, 10] }), { slack: 0.02, damping: 1, wind: [12, 0, 0], lwc: 0.3, temperature: -6, hours: 2, seconds: 10 });
  g.assert('rime_into_wind', rimed, { expect: ['point.rime.max > 0.0404', 'point.rime.max < 0.0479', 'point.rimeDir.min.x < -0.99'], values: ['point.rime.max', 'point.rimeDir.min.x'] });

  const storm = g.rope('blizzard', g.line('fixed', { from: [0, 5, -15], to: [0, 5, 15] }), { slack: 0.03, damping: 0.2, wind: [35, 0, 0], gust: 0.45, lwc: 0.4, snowfall: 4, temperature: -12, hours: 6, seconds: 15 });
  g.assert('blizzard_within_limit', storm, { expect: ['detail.rope.peakTension < detail.rope.limit', 'detail.rope.rime > 0.02'], values: ['detail.rope.peakTension', 'detail.rope.limit', 'detail.rope.rime'] });
});
