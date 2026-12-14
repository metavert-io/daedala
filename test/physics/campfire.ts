// A campfire (the campfire op, daedala/solvers/campfire) against what is known.
// - Char rate: wood under a steady 50 kW/m^2 (a cone calorimeter's exposure, its flames kept off) chars inward at 0.5 to
//   1.1 mm/min, the range between Eurocode 5's 0.65 mm/min for wood in a standard fire and Butler's 0.022 q (1.1 at
//   50 kW/m^2); slower at 25 kW/m^2. Measured 2026-12-13 (a 12 cm log over 30 min): 0.62 and 0.28 mm/min.
// - Flame height: the plume's mean flame tip (where the gas on the fire's axis falls to 500 K above the air: McCaffrey's
//   plume from Heskestad's virtual origin) over a 0.3 m burner within 20 % of Heskestad's L = 0.235 Q^0.4 - 1.02 D from 15
//   to 250 kW. Measured: 0.84 to 0.92 of it.
// - Energy and mass: the heat released is exactly the volatiles burned times 14 MJ/kg plus the char burned times 30 MJ/kg;
//   over a small fire of tinder, kindling and sticks it comes to 12 to 19 MJ per kg of dry wood gasified (wood's effective
//   heat of combustion: 12 to 15 in crib fires, 18.5 its lower heating value), and what is left plus what left as gas is
//   what was laid, within 0.5 %.
// - A crib: 2 cm sticks crossed six layers deep, lit by a burner for a minute, peak near the crib burning rate of Block and
//   Heskestad (regression 2.2e-6 b^-0.6 m/s over all the sticks' surface: 57 kW). Measured: 92 kW, 1.6 times it (the model
//   runs hot at a crib's peak; the check holds it within 45 % of the larger).
// - Ember colour: Planck's law through the CIE 1931 colour matching functions in sRGB, against the published blackbody
//   colours (2-degree observer, 8-bit sRGB, largest channel 255): 1000 K 255 56 0, 1500 K 255 109 0, 2000 K 255 137 18,
//   3000 K 255 180 107, within 12 of 255; and blackbody light's luminous efficacy peaks near 95 lm/W at 6600 K.
import { graph } from 'daedala';
import { blackbody } from 'daedala/solvers/campfire';

// a quaternion turning +Y onto a unit axis
const toAxis = (a: number[]): number[] => {
  const d = a[1], c = [a[2], 0, -a[0]], w = 1 + d, l = Math.hypot(c[0], c[1], c[2], w);
  return l < 1e-9 ? [1, 0, 0, 0] : [c[0] / l, c[1] / l, c[2] / l, w / l];
};
const lying = (pos: number[]) => ({ pos, quat: [0, 0, Math.SQRT1_2, Math.SQRT1_2] });   // (long axis along x)
// a teepee: n pieces leaning from a ring of feet to a point above the middle
function teepee(type: string, n: number, len: number, d: number, foot: number, height: number, t0: number, dt: number, id: string) {
  const out: any[] = [];
  for (let k = 0; k < n; k++) {
    const a = 2 * Math.PI * (k + 0.5 * (id.length % 2)) / n, f = [foot * Math.cos(a), 0.0, foot * Math.sin(a)], top = [0.02 * Math.cos(a + 2), height, 0.02 * Math.sin(a + 2)];
    const ax = [top[0] - f[0], top[1] - f[1], top[2] - f[2]], l = Math.hypot(ax[0], ax[1], ax[2]), u = ax.map(v => v / l);
    out.push({ id: `${id}${k}`, type, length: len, diameter: d, tPlace: t0 + k * dt, pose: { pos: [f[0] + u[0] * len / 2, f[1] + u[1] * len / 2 + d / 2, f[2] + u[2] * len / 2], quat: toAxis(u) } });
  }
  return out;
}

export default graph('campfire', g => {
  // char rate under a steady flux
  for (const [name, flux, lo, hi] of [['char_50', 50, 0.5, 1.1], ['char_25', 25, 0.15, 0.5]] as const) {
    const log = g.campfire(name, { fuel: [{ id: 'log', type: 'log', length: 0.4, diameter: 0.12, tPlace: 0, pose: lying([0, 0.3, 0]) }], exposure: { flux, flames: false }, seconds: 1800, every: 30 });
    g.assert(`${name}_rate`, log, { expect: [`detail.campfire.charRate >= ${lo}`, `detail.campfire.charRate <= ${hi}`], values: ['detail.campfire.charRate', 'detail.campfire.charDepth'] });
  }

  // flame height over a burner against Heskestad
  for (const Q of [15, 40, 100, 250]) {
    const b = g.campfire(`burner_${Q}`, { burner: { hrr: Q, diameter: 0.3, at: [0, 0, 0] }, seconds: 1, every: 1 });
    g.assert(`heskestad_${Q}`, b, { expect: `approx(detail.campfire.plumeFlameHeight, 0.235 * ${Q} ^ 0.4 - 1.02 * 0.3, 0.2)`, values: ['detail.campfire.plumeFlameHeight', `0.235 * ${Q} ^ 0.4 - 1.02 * 0.3`] });
  }

  // a small fire: tinder, a kindling teepee, sticks laid while it burns
  const fuel = [
    { id: 'tinder', type: 'tinder', length: 0.15, diameter: 0.09, tPlace: 0, pose: lying([0, 0.045, 0]) },
    ...teepee('kindling', 10, 0.32, 0.009, 0.11, 0.26, 2, 0.5, 'k'),
    ...teepee('stick', 6, 0.4, 0.022, 0.17, 0.3, 50, 2, 'f'),
  ];
  const small = g.campfire('small_fire', { fuel, ignition: { t: 10, point: [0.06, 0.05, 0] }, seconds: 420, every: 10 });
  g.assert('energy_accounted', small, { expect: ['approx(detail.campfire.accounting, 1, 1e-6)', 'detail.campfire.heatOfCombustion >= 12', 'detail.campfire.heatOfCombustion <= 19', 'approx(detail.campfire.massBalance, 1, 0.005)'], values: ['detail.campfire.heatOfCombustion', 'detail.campfire.massBalance', 'detail.campfire.peak.hrr', 'detail.campfire.energy'] });
  g.assert('it_catches_and_grows', small, { expect: ['detail.campfire.firstCatch < 12', 'detail.campfire.peak.hrr > 5', 'detail.campfire.bed.mass > 0.005'], values: ['detail.campfire.firstCatch', 'detail.campfire.peak', 'detail.campfire.bed'] });

  // a crib of 2 cm sticks against the crib burning rate
  const b = 0.02, layers = 6, n = 4, s = b * 1.5, L = n * b + (n - 1) * s + 0.02, crib: any[] = [];
  for (let l = 0; l < layers; l++) for (let k = 0; k < n; k++) {
    const off = -((n - 1) * (b + s)) / 2 + k * (b + s), y = 0.05 + b / 2 + l * b * 0.98;
    crib.push({ id: `c${l}_${k}`, type: 'stick', length: L, diameter: b, tPlace: 0, moisture: 0.08, pose: l % 2 ? { pos: [off, y, 0], quat: [Math.SQRT1_2, 0, 0, Math.SQRT1_2] } : { pos: [0, y, off], quat: [0, 0, Math.SQRT1_2, Math.SQRT1_2] } });
  }
  const area = layers * n * Math.PI * b * L, rate = 660 * 2.2e-6 * Math.pow(b, -0.6) * area * 13e3;   // kW, fully involved
  const cr = g.campfire('crib', { fuel: crib, burner: { hrr: 6, diameter: 0.15, at: [0, 0, 0], until: 60 }, seconds: 300, every: 10 });
  g.assert('crib_rate', cr, { expect: `approx(detail.campfire.peak.hrr, ${rate.toFixed(2)}, 0.45)`, values: ['detail.campfire.peak', `${rate.toFixed(2)}`] });

  // ember colour against the published blackbody colours, and the efficacy of blackbody light
  const colour = g.generate('ember_colour', { code: ({ detail }: any) => {
    const enc = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055) * 255;
    const table: [number, number[]][] = [[1000, [255, 56, 0]], [1500, [255, 109, 0]], [2000, [255, 137, 18]], [3000, [255, 180, 107]]];
    let worst = 0;
    for (const [T, ref] of table) { const c = blackbody(T).rgb.map(enc); for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(c[k] - ref[k])); }
    let peak = 0, at = 0; for (let T = 3000; T <= 12000; T += 100) { const e = blackbody(T).efficacy; if (e > peak) { peak = e; at = T; } }
    detail.colour = { worst, peakEfficacy: peak, peakAt: at };
    return { P: [0, 0, 0] };
  } });
  g.assert('ember_colour_is_planck', colour, { expect: ['detail.colour.worst <= 12', 'approx(detail.colour.peakEfficacy, 95, 0.05)', 'approx(detail.colour.peakAt, 6600, 0.08)'], values: ['detail.colour'] });
});
