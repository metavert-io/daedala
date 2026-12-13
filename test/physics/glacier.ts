// A valley glacier by the shallow-ice approximation (glacier), against what must hold for any glacier:
// 1. Ice is conserved: volume = start + mass balance - outflow + clipped, to round-off (budget.residual), clipping
//    negligible.
// 2. Steady state: the accumulation over the glacier balances the ablation (it ends inside the grid), the accumulation-area
//    ratio is an alpine glacier's (about 0.5 to 0.7: Meier and Post 1962), the tongue lies below the ELA.
// 3. Crevasses where the bed steps down (an icefall's kind) and transverse ones, and a bergschrund at the head.
// 4. Seracs only where the bed is steeper than their slope.
import { graph } from 'daedala';

export default graph('glacier-physics', g => {
  const bed = g.heightfield('bed', { size: [2400, 6000], dx: 20, layers: { height: '2300 + 0.11 * (z + 3000) + 0.0005 * x * x + 160 / (1 + exp(-(z - 0) / 50)) + 900 / (1 + exp(-(z - 2300) / 200))' } });
  const ice = g.glacier('ice', bed, { ela: 3000, years: 1200 });
  g.assert('ice_conserved', ice, { expect: ['abs(detail.glacier.budget.residual) < 1e-6 * detail.glacier.budget.balance + 1', 'detail.glacier.budget.clipped < 1e-4 * detail.glacier.accumulation * detail.glacier.years'], values: ['detail.glacier.budget'] });
  g.assert('steady_flux_balance', ice, { expect: ['detail.glacier.steady < 2e-4', 'abs(detail.glacier.accumulation + detail.glacier.ablation) < 0.04 * detail.glacier.accumulation', 'detail.glacier.aar > 0.45', 'detail.glacier.aar < 0.8', 'detail.glacier.tongue < 3000'], values: ['detail.glacier.accumulation', 'detail.glacier.ablation', 'detail.glacier.aar', 'detail.glacier.tongue'] });
  g.assert('crevasses_and_bergschrund', ice, { expect: ['detail.glacier.crevasses.byKind.icefall > 0', 'detail.glacier.crevasses.byKind.transverse > 0', 'detail.glacier.bergschrund.lines >= 1'], values: ['detail.glacier.crevasses.byKind', 'detail.glacier.bergschrund.length'] });
  const blocks = g.seracs('seracs', ice, { slope: 22, minIce: 12 });
  g.assert('seracs_on_steep_bed', blocks, { expect: ['detail.seracs.count > 5', 'detail.seracs.minBedSlope >= 22'], values: ['detail.seracs.count', 'detail.seracs.minBedSlope'] });
});
