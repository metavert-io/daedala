// Sand packs and stands: two checks of the material point method's sand that the column collapse does not make.
//
// At a bench's scale (cells 6 mm across, the size a machine's sand runs at):
// 1. A loose cloud settles to a packed bed. Grains strewn two to a cell (a quarter of the sand's packed density) fall up to
//    0.35 m into a box 0.12 m across and must end packed: the bed's bulk density, in a slab inside it, within 8 % of the
//    packed density (1550 kg/m^3 for quartz sand: 1430 to 1670). Before 2026-12-14 the pressure a grain's arrival built was
//    kept although its neighbours were apart, and the cloud stood as a sparse foam at about 15 % of it (a heap poured into a
//    bucket filled the bucket).
// (The angle of repose is checked in test/unit/mpm-bodies.test.js, with the solids a machine's sand runs with: sand poured
// onto a plate in these 6 mm cells, its friction 1.0, heaps with its flank at 30 to 35 degrees; at the default 0.62 the same
// heap stands at 10 to 15, and a slumped squat cylinder at about 20.)
import { graph } from 'daedala';

export default graph('sand-packing', g => {
  const dx = 0.006, W = 0.06;
  // (two grains a cell: a quarter of packed; packed, the bed is about twelve cells deep)
  const cloud = g.fill('cloud', { shape: 'box', center: [0, 0.2, 0], size: [2 * W, 0.3, 2 * W], spacing: dx / 2 ** (1 / 3), material: 'sand', seed: 2 });
  const fell = g.mpm('settle', cloud, { min: [-W, 0, -W], max: [W, 0.4, W], dx, seconds: 1.5, fps: 120, substeps: 140, bakeFps: 0 });
  const bed = g.wrangle('bed', fell, {
    reads: ['P'], writes: { packing: 'f32' },
    // the bed's packing: in a slab inside it (from a cell above the floor to three fifths of the bed's top, the height under
    // 97 % of the grains), the volume its grains fill packed (an eighth of a cell each) over the slab's
    code: ({ n, P, packing }) => {
      const ys = []; for (let i = 0; i < n; i++) ys.push(P[i * 3 + 1]); ys.sort((a, b) => a - b);
      const top = ys[Math.floor(n * 0.97)], y0 = 0.006, y1 = 0.6 * top, m = ys.filter(y => y >= y0 && y < y1).length;
      const v = m * 0.006 ** 3 / 8 / (0.12 * 0.12 * (y1 - y0));
      for (let i = 0; i < n; i++) packing[i] = v;
    },
  });
  g.assert('loose_cloud_packs', bed, { expect: ['within(point.packing.mean, 1.0, 0.08)', 'point.v.maxLength < 0.05'], values: ['point.packing.mean', 'point.v.maxLength'] });

});
