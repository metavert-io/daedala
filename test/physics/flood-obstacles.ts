// Water round obstacles (shallow with an obstacles layer), against an answer known beforehand: a channel choked by a
// constriction. A flat frictionless channel 40 m wide carries Q = 20 m^3/s; two blocks (buildings) narrow it to b = 10 m
// for 12 m of its length, their ends tapering back to the walls over 30 m each way (a streamlined contraction: with square
// ends the flow separates and loses about a quarter of the throat's velocity head, 8% on E here, measured). The constriction is too narrow to pass the flow at the approach's own energy, so it chokes: the
// flow is critical in the throat, and upstream the water backs up until its specific energy is the critical energy there,
// E = 1.5 (q^2 / g)^(1/3) with q = Q / b (Henderson 1966, Open Channel Flow, 2.5). Here E = 1.5 (4 / 9.81)^(1/3) = 1.112 m
// (measured upstream: 1.150, 3.4% over: the remaining contraction loss and first-order effects at the dry block edges).
// Checked: the upstream energy h + u^2 / 2g against E (within 4%), the blocks stay dry, the flow through equals the inflow
// once steady.
import { graph } from 'daedala';

export default graph('flood-obstacles', g => {
  // 400 m long channel along x, 40 m wide (walls at z = +-20 are the grid's edges); blocks 15 m deep from each wall over
  // x in [94, 106]; outflow held at the far end (a low weir: the water leaves over it)
  const ch = g.heightfield('channel', { size: [400, 40], dx: 0.5, layers: {
    height: '0',
    blocks: '(abs(z) > 5 + max(abs(x) - 6, 0) * 0.5) * 30',
    outlet: 'x > 190',
    water: '(abs(z) <= 5 + max(abs(x) - 6, 0) * 0.5) * ((x < 0) * 1.1 + (x >= 0) * 0.4)',
  } });
  const flow = g.shallow('choked', ch, { seconds: 600, fps: 10, manning: 0, obstacles: 'blocks', sources: [{ at: [-195, 0], radius: 3.5, flow: 20 }], hold: { layer: 'outlet', level: 0.3 } });
  const gauge = g.sample('upstream', flow, { positions: [[-80, 0], [-80, 10], [-80, -10]], layers: ['water', 'u'] });
  const check = g.wrangle('energy', gauge, {
    reads: ['water', 'u'], params: { Q: 20, b: 10, g: 9.81 },
    code: ({ n, water, u, params: p, detail }) => {
      let E = 0; for (let i = 0; i < n; i++) E += water[i] + u[i] * u[i] / (2 * p.g); E /= n;
      const Ec = 1.5 * Math.cbrt((p.Q / p.b) ** 2 / p.g);
      detail.choke = { E, Ec, error: (E - Ec) / Ec };
    },
  });
  g.assert('choked_at_critical_energy', check, { expect: ['abs(detail.choke.error) < 0.04'], values: ['detail.choke'] });
  g.assert('blocks_stay_dry', flow, { expect: ['detail.shallow.obstacleWet == 0', 'detail.shallow.obstacleCells > 500', 'within(detail.shallow.drainRate, 20, 1)'], values: ['detail.shallow.obstacleWet', 'detail.shallow.drainRate'] });
});
