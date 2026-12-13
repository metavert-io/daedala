// Wildland fire (the firespread op) against answers known beforehand.
// - BehavePlus: fuel model GS4 at 6/7/8 % dead and 60/90 % live moisture, a 5 mi/h 20-ft wind blowing up a 30 % slope,
//   midflame factor 0.16986 (50 % cover of 30 ft trees, crown ratio 0.5): head 8.876216 ch/h (0.049600 m/s) and backing
//   2.916147 ch/h (0.016295 m/s) along the ground (firelab/behave's tests). The grid's fire runs at those rates.
// - Wind: short grass (FM1) on flat ground in a 2 m/s midflame wind: the head runs at Rothermel's rate (0.42155 m/s) and the
//   burned shape is Anderson's ellipse, 1.505 long per wide; its area pi L W / 4 grows as t^2 (at 450 s and 900 s).
// - Slope: with no wind, on the slope where Rothermel's slope factor is 1 (tan 0.1559 for FM1), the fire runs up it twice
//   as fast as on flat ground, and down it at the ellipse's backing rate.
// - A 4 m road (bare ground) stops a grass fire of about 430 kW/m: nothing beyond it burns.
// - Crowns (TU5 under 20 m trees, an 8 m/s wind, 805 kW/m at the head): with crowns from 2 m up the fire torches them (Van
//   Wagner's threshold, 476 kW/m, is below its intensity) but runs in them only where the canopy is dense enough: the crown's
//   rate, 3.34 times fuel model 10's (0.273 m/s), reaches 3 / CBD for 0.3 kg/m^3 (0.167 m/s), not for 0.1 (0.5 m/s). With
//   crowns from 6 m up (2476 kW/m) it stays on the ground.
// Measured 2026-12-12 (expected in brackets): BehavePlus head 0.0496003 m/s [0.0496003], backing 0.0162954 [0.0162954];
// FM1 head 0.4215549 m/s [0.4215548], length per width 1.4966 [1.5049], area 97 860 m^2 [98 426] at 900 s and 24 456
// [24 606] at 450 s (ratio 4.0015); up the slope 0.0467899 m/s [0.0467899 = 2 x 0.0233949], down it 0.0196429 [0.0196429];
// nothing past the road; 191 of 265 cells torch under the open canopy, 868 crown under the dense one (head 0.2733 m/s), none
// under the high one. The scene cooks in about half a second.
import { graph } from 'daedala';
import { rothermel } from 'daedala/solvers/firespread';

const M = { d1: 0.06, d10: 0.07, d100: 0.08, herb: 0.6, woody: 0.9, foliar: 1.0 };
const CHH = 20.1168 / 3600;   // m/s per chain/hour

export default graph('firespread', g => {
  // BehavePlus' known answer on a 30 % slope
  const slope30 = g.heightfield('slope30', { size: [400, 120], dx: 1, layers: { height: '0.3 * x' } });
  const gs4 = g.firespread('gs4', slope30, { models: ['GS4'], moisture: M, wind: { speed: 5 * 0.44704, toward: 0 }, windReduction: 0.16985548, seconds: 3000, ignitions: [[-150, 0]] });
  const along = Math.sqrt(1 + 0.3 * 0.3);
  const rate = (name: string, src: any, a: number, b: number) => g.sample(name, src, { positions: [[a, 0], [b, 0]], layers: ['arrival'] });
  g.assert('behaveplus_head', rate('gs4_head', gs4, -100, -20), { expect: `approx(80 * ${along} / (point.arrival.max - point.arrival.min), ${8.876216 * CHH}, 0.01)`, values: [`80 * ${along} / (point.arrival.max - point.arrival.min)`] });
  g.assert('behaveplus_backing', rate('gs4_back', gs4, -190, -160), { expect: `approx(30 * ${along} / (point.arrival.max - point.arrival.min), ${2.91614659 * CHH}, 0.02)`, values: [`30 * ${along} / (point.arrival.max - point.arrival.min)`] });

  // wind on flat ground: Rothermel's head rate, Anderson's ellipse, area as t^2
  const flat = g.heightfield('flat', { size: [700, 400], dx: 2, layers: { height: '0' } });
  const fm1 = rothermel('FM1', { moisture: M, wind: 2 });
  const windy = (name: string, seconds: number) => g.firespread(name, flat, { models: ['FM1'], moisture: M, wind: { speed: 5, toward: 0 }, windReduction: 0.4, seconds, ignitions: [[-250, 0]] });
  const w900 = windy('wind900', 900), w450 = windy('wind450', 450);
  g.assert('head_rate', rate('wind_head', w900, -150, 50), { expect: `approx(200 / (point.arrival.max - point.arrival.min), ${fm1.ros}, 0.01)`, values: ['200 / (point.arrival.max - point.arrival.min)'] });
  g.assert('anderson_ellipse', w900, { expect: `approx(detail.firespread.length / detail.firespread.width, ${fm1.lb}, 0.02)`, values: ['detail.firespread.length / detail.firespread.width', 'detail.firespread.length'] });
  const area = (t: number) => Math.PI / 4 * ((fm1.ros + fm1.backing) * t) ** 2 / fm1.lb;
  g.assert('area_t2_900', w900, { expect: `approx(detail.firespread.burnedArea, ${area(900)}, 0.02)`, values: ['detail.firespread.burnedArea'] });
  g.assert('area_t2_450', w450, { expect: `approx(detail.firespread.burnedArea, ${area(450)}, 0.02)`, values: ['detail.firespread.burnedArea'] });

  // slope doubling: where phi_s = 1
  const tan = 1 / Math.sqrt(rothermel('FM1', { moisture: M, slope: 1 }).phiS), up = rothermel('FM1', { moisture: M, slope: tan });
  const hill = g.heightfield('hill', { size: [300, 200], dx: 1, layers: { height: `${tan} * x` } });
  const climb = g.firespread('climb', hill, { models: ['FM1'], moisture: M, seconds: 1800, ignitions: [[-40, 0]] });
  const ground = Math.sqrt(1 + tan * tan);
  g.assert('upslope_doubles', rate('climb_up', climb, -20, 20), { expect: `approx(40 * ${ground} / (point.arrival.max - point.arrival.min), ${2 * up.ros0}, 0.01)`, values: ['40 * ' + ground + ' / (point.arrival.max - point.arrival.min)'] });
  g.assert('downslope_backs', rate('climb_down', climb, -50, -60), { expect: `approx(10 * ${ground} / (point.arrival.max - point.arrival.min), ${up.backing}, 0.02)`, values: ['10 * ' + ground + ' / (point.arrival.max - point.arrival.min)'] });

  // a road stops a grass fire
  const road = g.heightfield('road', { size: [300, 160], dx: 1, layers: { height: '0', fuel: '(x > 0) * (x < 4)' } });
  const held = g.firespread('held', road, { models: ['FM1', 'NB9'], moisture: M, wind: { speed: 5, toward: 0 }, windReduction: 0.4, seconds: 1200, ignitions: [[-100, 0]] });
  const across = (name: string, x: number) => g.sample(name, held, { line: { from: [x, -70], to: [x, 70], count: 29 }, layers: ['arrival'] });
  g.assert('reaches_the_road', across('near_road', -2), { expect: 'point.arrival.min > 0', values: ['point.arrival.max'] });
  g.assert('road_holds', across('past_road', 6), { expect: 'point.arrival.max < 0', values: ['point.arrival.max'] });

  // crowns: torching above Van Wagner's threshold, not below; running where the crown's rate reaches 3 / CBD
  const stand = (base: number, cbd: number) => g.heightfield(`stand_${base}_${cbd * 10}`, { size: [200, 120], dx: 2, layers: { height: '0', cbh: base, cbd, cover: 0.6, trees: 20 } });
  const forest = (base: number, cbd: number) => g.firespread(`forest_${base}_${cbd * 10}`, stand(base, cbd), { models: ['TU5'], moisture: M, wind: { speed: 8, toward: 0 }, windReduction: 0.15, canopyBase: 'cbh', canopyDensity: 'cbd', canopyCover: 'cover', canopyHeight: 'trees', seconds: 1200, ignitions: [[-80, 0]] });
  g.assert('torches_low_crowns', forest(2, 0.1), { expect: ['detail.firespread.torchCells > 20', 'detail.firespread.activeCells == 0'], values: ['detail.firespread.torchCells', 'detail.firespread.cells', 'detail.firespread.crownRate'] });
  g.assert('crowns_dense_canopy', forest(2, 0.3), { expect: ['detail.firespread.activeCells > 20', 'detail.firespread.headRos > 0.27'], values: ['detail.firespread.activeCells', 'detail.firespread.headRos', 'detail.firespread.maxIntensity'] });
  g.assert('not_high_crowns', forest(6, 0.3), { expect: 'detail.firespread.crownCells == 0', values: ['detail.firespread.cells', 'detail.firespread.maxIntensity'] });
});
