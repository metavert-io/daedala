// Bodies moved by a shallow-water run's water (the rigid op's third input and water.shallow: daedala/solvers/surf-bodies,
// Swash's water forces on each piece's hull from its patch of water read each frame).
// - A driftwood log lifted off the sand by the rising tide: a 32-sided prism 0.34 m across and 3 m long, 520 kg/m^3, lying
//   across a 1:20 beach 0.2 m above still water; the tide (2 m range, 120 s period, so that it is 1 m up after 30 s) floods
//   it 0.8 m deep. Then it floats as Archimedes says: 0.5073 of it under (within 1 %, chosen), its axis 1.95 mm below the
//   water's level where it is (the solved surface in the nearest cell; within 1 cm, chosen), its lowest point clear of the
//   sand.
// - Swell carries a float shoreward and leaves it on the beach: a ball 0.3 m across, 120 kg/m^3, floating 12 m out from the
//   still waterline (0.6 m of water) in a regular swell (Hs 0.6 m, 8 s) breaking on the 1:20 beach. After 80 s it has been
//   carried at least 6 m toward the shore (tested behaviour: floating things are carried in by the surf; no closed form).
import { graph } from 'daedala';

const prism = (n: number, r: number, L: number, c: number[]) => {
  const P: number[][] = [];
  for (const e of [-L / 2, L / 2]) for (let i = 0; i < n; i++) P.push([c[0] + r * Math.cos(2 * Math.PI * i / n), c[1] + r * Math.sin(2 * Math.PI * i / n), c[2] + e]);
  return P;
};

export default graph('surf-bodies', g => {
  const none = g.points('no_colliders', { positions: [] });
  // the beach: x from -20 to 20, the still waterline at 10, a 6 m band along the seaward edge
  const beach = g.heightfield('beach', { size: [40, 8], dx: 0.1, layers: { height: 'max(0.05 * (x - 10), -1.5)', water: 'max(-height, 0)', sea: 'clamp((-14 - x) / 6, 0, 1) ** 2' } });
  const logPts = prism(32, 0.17, 3.0, [14, 0.2 + 0.17 + 0.01, 0]);
  const log = g.points('log', { positions: logPts.map(p => [p[0], p[1], p[2]]), attribs: { id: logPts.map(() => 0) } });
  const tide = g.rigid('log_on_the_tide', [log, none, beach], { piece: 'id', seconds: 30, fps: 60, density: 520, water: { shallow: { manning: 0.02, sea: { layer: 'sea', level: 0, tide: [2, 120], rate: 14 } } } });
  const lifted = g.fieldwrangle('log_lifted', [tide, tide], { reads: ['water', 'height'], writes: ['mark'], code: ({ n, x, z, water, height, mark, input, detail }) => {
    const p = input(1), P = p.P; let cx = 0, cy = 0, cz = 0, lo = Infinity, xlo = 0;
    for (let i = 0; i < p.n; i++) { cx += P[i * 3]; cy += P[i * 3 + 1]; cz += P[i * 3 + 2]; if (P[i * 3 + 1] < lo) { lo = P[i * 3 + 1]; xlo = P[i * 3]; } }
    cx /= p.n; cy /= p.n; cz /= p.n;
    // the water's level where the log is (the nearest cell), and its lowest point above the sand under it
    let best = 0, bd = Infinity; for (let i = 0; i < n; i++) { const d = (x[i] - cx) ** 2 + (z[i] - cz) ** 2; if (d < bd) { bd = d; best = i; } mark[i] = 0; }
    detail.cx = cx; detail.level = water[best] + height[best]; detail.axisBelowLevel = detail.level - cy; detail.clear = lo - 0.05 * (xlo - 10);
  } });
  g.assert('log_floats_on_the_tide', lifted, {
    expect: ['approx(detail.rigid.water.pieces[0].part, 520 / 1025, 0.01)', 'within(detail.axisBelowLevel, 0.00195, 0.01)', 'detail.clear > 0.3'],
    values: ['detail.rigid.water.pieces', 'detail.axisBelowLevel', 'detail.level', 'detail.clear', 'detail.cx', 'detail.rigid.water.shallow.sea'],
  });

  // the float in the surf
  const ball = g.sphere('float', { radius: 0.15, center: [-2, 0.086, 0] });
  const surf = g.rigid('float_in_the_surf', [ball, none, beach], { seconds: 80, fps: 60, density: 120, water: { shallow: { manning: 0.02, surf: {}, sea: { layer: 'sea', level: 0, rate: 14, swell: { height: 0.6, period: 8, heading: 0, regular: 1 } } } } });
  const carried = g.wrangle('float_carried', surf, { reads: ['P'], code: ({ n, P, detail }) => { let x = 0; for (let i = 0; i < n; i++) x += P[i * 3]; detail.moved = x / n + 2; } });
  g.assert('float_carried_in_by_the_surf', carried, { expect: 'detail.moved > 6', values: ['detail.moved', 'detail.rigid.water.pieces'] });
});
