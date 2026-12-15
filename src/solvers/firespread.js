// Wildland fire spread over a grid of cells, in plain JavaScript: browser-safe (no three.js, no Node APIs), so a page runs it
// live (daedala/solvers/firespread) and the firespread op runs the same code. SI units in and out.
//
// Surface fire: Rothermel (1972) with Albini's (1976) refinements, as BehavePlus computes it (Andrews 2018, RMRS-GTR-371; the
// engine of firelab/behave, whose test values test/unit/firespread.test.js checks): dead and live categories, the net load
// weighted by size class, live moisture of extinction from Albini's formula, curing of the herbaceous load in Scott and
// Burgan's dynamic models (all of it dead below 30 % moisture, none above 120 %), wind and slope factors added as vectors
// (FARSITE: Finney 1998), the effective wind speed, and on request the wind limit (Rothermel's 0.9 I_R, or 96.8 I_R^(1/3)
// from Andrews, Cruz and Rothermel 2013; BehavePlus now leaves it off, as here by default). The empirical constants are in
// Rothermel's units (ft, lb, Btu, min) and are applied in them; everything that comes in or goes out is SI.
// Shape: Anderson's (1983) length-to-breadth ratio from the effective midflame wind (0.936 e^(0.2566 U) + 0.461 e^(-0.1548 U)
// - 0.397, U in m/s, as BehavePlus; at most 8), the ignition at the rear focus of the ellipse, so the rate in a direction theta
// from the head is R (1 - e) / (1 - e cos theta): backing R (1 - e) / (1 + e), flanking (head + back) / (2 LB).
// Intensity: Byram's I = H_A R (kW/m), H_A = I_R t_r with Anderson's (1969) residence time t_r = 384 / sigma (min, sigma in
// 1/ft); flame length 0.0775 I^0.46 (Byram 1959); crown fires, Thomas (1963): 0.0266 I^(2/3).
// Crown fire: Van Wagner (1977): it starts where the surface fire's intensity reaches I_0 = (0.010 CBH (460 + 25.9 FMC))^1.5
// (kW/m; CBH m, foliar moisture %) and runs as an active crown fire where its rate reaches 3.0 / CBD (m/min, CBD kg/m^3).
// Its rate is Rothermel's (1991) correlation, 3.34 times fuel model 10's rate at 0.4 times the 20-ft wind on flat ground (not
// Cruz et al. 2005), its shape 1 + 0.125 U20 (mi/h) long per wide, down the wind. A passive (torching) fire spreads at the
// surface rate; its intensity counts the crown fraction burned, 1 - exp(-0.23 (R - R_0)) (m/min; Van Wagner 1993), R_0 the
// surface rate that just starts it. Canopy fuel load CBD (height - CBH), 18 608 kJ/kg (BehavePlus' 8000 Btu/lb).
// Wind from 20 ft (6.1 m) to midflame: Albini and Baughman (1979): from the fuel bed's depth in the open, from the canopy's
// cover, height and crown ratio under it (sheltered where the trees fill a twentieth of the space and stand over 6 ft).
// Embers: Schroeder's (1969) probability of ignition from the 1-h moisture and the fuel's temperature (the air plus the sun:
// 25 - 20 x shade degrees F, shade the canopy cover where the ember lands). Firebrands from torching and crowning cells, after
// Albini (1979) but simplified: one lofts to 4.24 times the cell's flame length plus half the canopy's height (Albini's
// torching tree burning about a minute) and lands down the 20-ft wind, as far as Albini's flat-terrain distance times a
// share drawn between 0.2 and 1, within 10 degrees of the wind.
//
// Over the grid: arrival times by the least travel time (Dijkstra with a binary heap) over a stencil of 16 neighbours (8 or
// 32 on request; 16 directions keep fires from turning into diamonds). A move takes its length along the ground (its rise
// from the height field) times the mean slowness of the cells its straight line crosses, each cell's rate the one its own
// ellipse (its fuel, wind, slope, canopy) gives in the move's direction, so slope and wind act per direction. A move that
// crosses a cell that cannot burn, or squeezes between two at a corner, is blocked: a break one cell wide holds.
// Moves along 16 directions alone cut the head off a long fire whose wind blows between them (an ellipse 2.5 long per wide,
// 17 degrees off the grid, came out 2.2), so a cell is also tried along a straight line, at any angle, from the cell its
// neighbour was reached from, when that is within reach (8 cells; as Theta* does for paths): the same fire comes out 2.43,
// and 6.6 for one 7 long per wide. Such a line never arrives before the cell being burnt (events stay in time order) and
// never starts from a cell lit before the weather last changed.

const FT = 0.3048, LBM = 0.45359237, BTU = 1.05505585, MPH = 0.44704, MILE = 1609.344;
const LOAD = LBM / (FT * FT);          // kg/m^2 per lb/ft^2
const HEAT = BTU / LBM;                // kJ/kg per Btu/lb
const FPM = FT / 60;                   // m/s per ft/min
const KWM = BTU / FT;                  // kW/m per Btu/ft/s
const KWM2 = BTU / (FT * FT) / 60;     // kW/m^2 per Btu/ft^2/min
const KJM2 = BTU / (FT * FT);          // kJ/m^2 per Btu/ft^2
const TPA = 2000 / 43560;              // lb/ft^2 per ton/acre
export const CANOPY_HEAT = 8000 * HEAT;   // kJ/kg, foliage burning in a crown fire

// The standard fuel models in BehavePlus' units: code, name, depth (ft), dead moisture of extinction, heat dead and live
// (Btu/lb), loads 1-h, 10-h, 100-h, live herbaceous, live woody (lb/ft^2), SAV of 1-h, herb, woody (1/ft; 10-h is 109, 100-h
// 30), dynamic. Anderson (1982) for FM1..FM13; Scott and Burgan (2005) for the 40 (loads in tons/acre there).
const t = TPA;
const ROWS = [
  ['FM1', 'Short grass', 1.0, 0.12, 8000, 8000, 0.034, 0, 0, 0, 0, 3500, 1500, 1500, 0],
  ['FM2', 'Timber grass and understory', 1.0, 0.15, 8000, 8000, 0.092, 0.046, 0.023, 0.023, 0, 3000, 1500, 1500, 0],
  ['FM3', 'Tall grass', 2.5, 0.25, 8000, 8000, 0.138, 0, 0, 0, 0, 1500, 1500, 1500, 0],
  ['FM4', 'Chaparral', 6.0, 0.20, 8000, 8000, 0.230, 0.184, 0.092, 0, 0.230, 2000, 1500, 1500, 0],
  ['FM5', 'Brush', 2.0, 0.20, 8000, 8000, 0.046, 0.023, 0, 0, 0.092, 2000, 1500, 1500, 0],
  ['FM6', 'Dormant brush, hardwood slash', 2.5, 0.25, 8000, 8000, 0.069, 0.115, 0.092, 0, 0, 1750, 1500, 1500, 0],
  ['FM7', 'Southern rough', 2.5, 0.40, 8000, 8000, 0.052, 0.086, 0.069, 0, 0.017, 1750, 1500, 1500, 0],
  ['FM8', 'Short needle litter', 0.2, 0.30, 8000, 8000, 0.069, 0.046, 0.115, 0, 0, 2000, 1500, 1500, 0],
  ['FM9', 'Long needle or hardwood litter', 0.2, 0.25, 8000, 8000, 0.134, 0.019, 0.007, 0, 0, 2500, 1500, 1500, 0],
  ['FM10', 'Timber litter and understory', 1.0, 0.25, 8000, 8000, 0.138, 0.092, 0.230, 0, 0.092, 2000, 1500, 1500, 0],
  ['FM11', 'Light logging slash', 1.0, 0.15, 8000, 8000, 0.069, 0.207, 0.253, 0, 0, 1500, 1500, 1500, 0],
  ['FM12', 'Medium logging slash', 2.3, 0.20, 8000, 8000, 0.184, 0.644, 0.759, 0, 0, 1500, 1500, 1500, 0],
  ['FM13', 'Heavy logging slash', 3.0, 0.25, 8000, 8000, 0.322, 1.058, 1.288, 0, 0, 1500, 1500, 1500, 0],
  ['NB1', 'Urban, developed'], ['NB2', 'Snow, ice'], ['NB3', 'Agricultural'], ['NB8', 'Open water'], ['NB9', 'Bare ground'],
  ['GR1', 'Short, sparse, dry climate grass', 0.4, 0.15, 8000, 8000, 0.10 * t, 0, 0, 0.30 * t, 0, 2200, 2000, 1500, 1],
  ['GR2', 'Low load, dry climate grass', 1.0, 0.15, 8000, 8000, 0.10 * t, 0, 0, 1.0 * t, 0, 2000, 1800, 1500, 1],
  ['GR3', 'Low load, very coarse, humid climate grass', 2.0, 0.30, 8000, 8000, 0.10 * t, 0.40 * t, 0, 1.50 * t, 0, 1500, 1300, 1500, 1],
  ['GR4', 'Moderate load, dry climate grass', 2.0, 0.15, 8000, 8000, 0.25 * t, 0, 0, 1.9 * t, 0, 2000, 1800, 1500, 1],
  ['GR5', 'Low load, humid climate grass', 1.5, 0.40, 8000, 8000, 0.40 * t, 0, 0, 2.50 * t, 0, 1800, 1600, 1500, 1],
  ['GR6', 'Moderate load, humid climate grass', 1.5, 0.40, 9000, 9000, 0.10 * t, 0, 0, 3.4 * t, 0, 2200, 2000, 1500, 1],
  ['GR7', 'High load, dry climate grass', 3.0, 0.15, 8000, 8000, 1.0 * t, 0, 0, 5.4 * t, 0, 2000, 1800, 1500, 1],
  ['GR8', 'High load, very coarse, humid climate grass', 4.0, 0.30, 8000, 8000, 0.5 * t, 1.0 * t, 0, 7.3 * t, 0, 1500, 1300, 1500, 1],
  ['GR9', 'Very high load, humid climate grass', 5.0, 0.40, 8000, 8000, 1.0 * t, 1.0 * t, 0, 9.0 * t, 0, 1800, 1600, 1500, 1],
  ['GS1', 'Low load, dry climate grass-shrub', 0.9, 0.15, 8000, 8000, 0.2 * t, 0, 0, 0.5 * t, 0.65 * t, 2000, 1800, 1800, 1],
  ['GS2', 'Moderate load, dry climate grass-shrub', 1.5, 0.15, 8000, 8000, 0.5 * t, 0.5 * t, 0, 0.6 * t, 1.0 * t, 2000, 1800, 1800, 1],
  ['GS3', 'Moderate load, humid climate grass-shrub', 1.8, 0.40, 8000, 8000, 0.3 * t, 0.25 * t, 0, 1.45 * t, 1.25 * t, 1800, 1600, 1600, 1],
  ['GS4', 'High load, humid climate grass-shrub', 2.1, 0.40, 8000, 8000, 1.9 * t, 0.3 * t, 0.1 * t, 3.4 * t, 7.1 * t, 1800, 1600, 1600, 1],
  ['SH1', 'Low load, dry climate shrub', 1.0, 0.15, 8000, 8000, 0.25 * t, 0.25 * t, 0, 0.15 * t, 1.3 * t, 2000, 1800, 1600, 1],
  ['SH2', 'Moderate load, dry climate shrub', 1.0, 0.15, 8000, 8000, 1.35 * t, 2.4 * t, 0.75 * t, 0, 3.85 * t, 2000, 1800, 1600, 0],
  ['SH3', 'Moderate load, humid climate shrub', 2.4, 0.40, 8000, 8000, 0.45 * t, 3.0 * t, 0, 0, 6.2 * t, 1600, 1800, 1400, 0],
  ['SH4', 'Low load, humid climate timber-shrub', 3.0, 0.30, 8000, 8000, 0.85 * t, 1.15 * t, 0.2 * t, 0, 2.55 * t, 2000, 1800, 1600, 0],
  ['SH5', 'High load, dry climate shrub', 6.0, 0.15, 8000, 8000, 3.6 * t, 2.1 * t, 0, 0, 2.9 * t, 750, 1800, 1600, 0],
  ['SH6', 'Low load, humid climate shrub', 2.0, 0.30, 8000, 8000, 2.9 * t, 1.45 * t, 0, 0, 1.4 * t, 750, 1800, 1600, 0],
  ['SH7', 'Very high load, dry climate shrub', 6.0, 0.15, 8000, 8000, 3.5 * t, 5.3 * t, 2.2 * t, 0, 3.4 * t, 750, 1800, 1600, 0],
  ['SH8', 'High load, humid climate shrub', 3.0, 0.40, 8000, 8000, 2.05 * t, 3.4 * t, 0.85 * t, 0, 4.35 * t, 750, 1800, 1600, 0],
  ['SH9', 'Very high load, humid climate shrub', 4.4, 0.40, 8000, 8000, 4.5 * t, 2.45 * t, 0, 1.55 * t, 7.0 * t, 750, 1800, 1500, 1],
  ['TU1', 'Light load, dry climate timber-grass-shrub', 0.6, 0.20, 8000, 8000, 0.2 * t, 0.9 * t, 1.5 * t, 0.2 * t, 0.9 * t, 2000, 1800, 1600, 1],
  ['TU2', 'Moderate load, humid climate timber-shrub', 1.0, 0.30, 8000, 8000, 0.95 * t, 1.8 * t, 1.25 * t, 0, 0.2 * t, 2000, 1800, 1600, 0],
  ['TU3', 'Moderate load, humid climate timber-grass-shrub', 1.3, 0.30, 8000, 8000, 1.1 * t, 0.15 * t, 0.25 * t, 0.65 * t, 1.1 * t, 1800, 1600, 1400, 1],
  ['TU4', 'Dwarf conifer understory', 0.5, 0.12, 8000, 8000, 4.5 * t, 0, 0, 0, 2.0 * t, 2300, 1800, 2000, 0],
  ['TU5', 'Very high load, dry climate timber-shrub', 1.0, 0.25, 8000, 8000, 4.0 * t, 4.0 * t, 3.0 * t, 0, 3.0 * t, 1500, 1800, 750, 0],
  ['TL1', 'Low load, compact conifer litter', 0.2, 0.30, 8000, 8000, 1.0 * t, 2.2 * t, 3.6 * t, 0, 0, 2000, 1800, 1600, 0],
  ['TL2', 'Low load broadleaf litter', 0.2, 0.25, 8000, 8000, 1.4 * t, 2.3 * t, 2.2 * t, 0, 0, 2000, 1800, 1600, 0],
  ['TL3', 'Moderate load conifer litter', 0.3, 0.20, 8000, 8000, 0.5 * t, 2.2 * t, 2.8 * t, 0, 0, 2000, 1800, 1600, 0],
  ['TL4', 'Small downed logs', 0.4, 0.25, 8000, 8000, 0.5 * t, 1.5 * t, 4.2 * t, 0, 0, 2000, 1800, 1600, 0],
  ['TL5', 'High load conifer litter', 0.6, 0.25, 8000, 8000, 1.15 * t, 2.5 * t, 4.4 * t, 0, 0, 2000, 1800, 1600, 0],
  ['TL6', 'High load broadleaf litter', 0.3, 0.25, 8000, 8000, 2.4 * t, 1.2 * t, 1.2 * t, 0, 0, 2000, 1800, 1600, 0],
  ['TL7', 'Large downed logs', 0.4, 0.25, 8000, 8000, 0.3 * t, 1.4 * t, 8.1 * t, 0, 0, 2000, 1800, 1600, 0],
  ['TL8', 'Long-needle litter', 0.3, 0.35, 8000, 8000, 5.8 * t, 1.4 * t, 1.1 * t, 0, 0, 1800, 1800, 1600, 0],
  ['TL9', 'Very high load broadleaf litter', 0.6, 0.35, 8000, 8000, 6.65 * t, 3.30 * t, 4.15 * t, 0, 0, 1800, 1800, 1600, 0],
  ['SB1', 'Low load activity fuel', 1.0, 0.25, 8000, 8000, 1.5 * t, 3.0 * t, 11.0 * t, 0, 0, 2000, 1800, 1600, 0],
  ['SB2', 'Moderate load activity fuel or low load blowdown', 1.0, 0.25, 8000, 8000, 4.5 * t, 4.25 * t, 4.0 * t, 0, 0, 2000, 1800, 1600, 0],
  ['SB3', 'High load activity fuel or moderate load blowdown', 1.2, 0.25, 8000, 8000, 5.5 * t, 2.75 * t, 3.0 * t, 0, 0, 2000, 1800, 1600, 0],
  ['SB4', 'High load blowdown', 2.7, 0.25, 8000, 8000, 5.25 * t, 3.5 * t, 5.25 * t, 0, 0, 2000, 1800, 1600, 0],
];

const CLASSES = ['d1', 'd10', 'd100', 'herb', 'woody'];
// The standard models in SI: depth (m), mx (dead moisture of extinction, fraction), heat { dead, live } (kJ/kg),
// load { d1, d10, d100, herb, woody } (kg/m^2), sav { ... } (1/m), dynamic (herbaceous load cures with herb moisture).
export const FUEL_MODELS = Object.freeze(Object.fromEntries(ROWS.map(r => {
  const [code, name, depth = 1, mx = 0.1, hd = 8000, hl = 8000, l1 = 0, l10 = 0, l100 = 0, lh = 0, lw = 0, s1 = 1500, sh = 1500, sw = 1500, dyn = 0] = r;
  const m = {
    code, name, depth: depth * FT, mx, heat: { dead: hd * HEAT, live: hl * HEAT },
    load: { d1: l1 * LOAD, d10: l10 * LOAD, d100: l100 * LOAD, herb: lh * LOAD, woody: lw * LOAD },
    sav: { d1: s1 / FT, d10: 109 / FT, d100: 30 / FT, herb: sh / FT, woody: sw / FT },
    dynamic: !!dyn,
  };
  m.burnable = CLASSES.some(k => m.load[k] > 0);
  return [code, Object.freeze(m)];
})));

// A model from its code ('TL8') or an object in the shape of FUEL_MODELS' (custom models; sav of 10-h and 100-h default to
// the standard 109 and 30 per foot, heat to 18 608 kJ/kg).
export function fuelModel(m) {
  if (typeof m === 'string') {
    const f = FUEL_MODELS[m] ?? FUEL_MODELS[m.toUpperCase()];
    if (!f) throw new Error(`Unknown fuel model '${m}'. Codes: ${Object.keys(FUEL_MODELS).join(', ')}.`);
    return f;
  }
  if (!m || typeof m !== 'object') throw new Error(`A fuel model is a code ('GR2') or an object, got ${JSON.stringify(m)}.`);
  const num = (v, what, lo = 0) => { if (typeof v !== 'number' || !Number.isFinite(v) || v < lo) throw new Error(`Fuel model ${m.code ?? '(custom)'}: ${what} must be a number >= ${lo}, got ${JSON.stringify(v)}.`); return v; };
  const load = {}, sav = {};
  for (const k of CLASSES) {
    load[k] = num(m.load?.[k] ?? 0, `load.${k}`);
    sav[k] = num(m.sav?.[k] ?? { d10: 109 / FT, d100: 30 / FT }[k] ?? 1500 / FT, `sav.${k}`, 1e-6);
  }
  const out = {
    code: m.code ?? 'custom', name: m.name ?? m.code ?? 'custom', depth: num(m.depth, 'depth', 1e-6), mx: num(m.mx, 'mx (dead moisture of extinction)', 1e-6),
    heat: { dead: num(m.heat?.dead ?? 8000 * HEAT, 'heat.dead'), live: num(m.heat?.live ?? 8000 * HEAT, 'heat.live') }, load, sav, dynamic: !!m.dynamic,
  };
  out.burnable = CLASSES.some(k => out.load[k] > 0);
  return out;
}

const bucket = s => (s >= 1200 ? 0 : s >= 192 ? 1 : s >= 96 ? 2 : s >= 48 ? 3 : s >= 16 ? 4 : -1);
// One category (dead or live) of a fuel bed, in Rothermel's units: loads lb/ft^2, sav 1/ft.
function category(L, S, Mo, h) {
  const a = L.map((l, i) => (S[i] > 1e-7 ? l * S[i] / 32 : 0)), A = a.reduce((p, q) => p + q, 0);
  const f = a.map(v => (A > 1e-7 ? v / A : 0)), sum = [0, 0, 0, 0, 0];
  S.forEach((s, i) => { const b = bucket(s); if (b >= 0) sum[b] += f[i]; });
  let wn = 0, Mf = 0, sigma = 0, load = 0, silica = 0;
  S.forEach((s, i) => {
    if (s <= 1e-7) return;
    const b = bucket(s);
    wn += (b >= 0 ? sum[b] : 0) * L[i] * (1 - 0.0555);
    Mf += f[i] * Mo[i]; sigma += f[i] * s; load += L[i]; silica += f[i] * 0.01;
  });
  return { A, f, wn, h: A > 1e-7 ? h : 0, Mf, sigma, load, silica };
}

const DEFAULT_MOISTURE = { d1: 0.06, d10: 0.07, d100: 0.08, herb: 0.6, woody: 0.9, foliar: 1.0 };

// The fuel bed's wind- and slope-free part, in Rothermel's units (internal).
function fuelBed(model, M) {
  const to = 1 / LOAD;
  const dL = [model.load.d1 * to, model.load.d10 * to, model.load.d100 * to, 0];
  const dS = [model.sav.d1 * FT, model.sav.d10 * FT, model.sav.d100 * FT, model.sav.herb * FT];
  const dM = [M.d1, M.d10, M.d100, M.d1];
  const lL = [model.load.herb * to, model.load.woody * to], lS = [model.sav.herb * FT, model.sav.woody * FT], lM = [M.herb, M.woody];
  const hadLive = lL[0] > 0 || lL[1] > 0;
  let cured = 0;
  if (model.dynamic && lL[0] > 0) {
    cured = M.herb < 0.3 ? 1 : M.herb <= 1.2 ? 1.333 - 1.11 * M.herb : 0;   // BehavePlus' line (it ends at 0.001)
    dL[3] = lL[0] * cured; lL[0] -= dL[3];
  }
  const dead = category(dL, dS, dM, model.heat.dead / HEAT), live = category(lL, lS, lM, model.heat.live / HEAT);
  const depth = model.depth / FT, At = dead.A + live.A;
  const bed = { model, burnable: model.burnable && At > 1e-7, cured, R0: 0, IR: 0 };
  if (!bed.burnable) return bed;
  const fd = dead.A / At, fl = 1 - fd;
  const sigma = fd * dead.sigma + fl * live.sigma;
  const rhoB = (dead.load + live.load) / depth, beta = rhoB / 32, betaOp = 3.348 * sigma ** -0.8189, rel = beta / betaOp;
  // moisture of extinction: dead from the model, live from Albini (1976)
  const mxDead = model.mx;
  let mxLive = 0;
  if (hadLive) {
    let fineDead = 0, fineDeadM = 0, fineLive = 0;
    dL.forEach((l, i) => { if (dS[i] > 1e-7) { const w = l * Math.exp(-138 / dS[i]); fineDead += w; fineDeadM += w * dM[i]; } });
    lL.forEach((l, i) => { if (lS[i] > 1e-7) fineLive += l * Math.exp(-500 / lS[i]); });
    const W = fineLive > 1e-7 ? fineDead / fineLive : 0, mfd = fineDead > 1e-7 ? fineDeadM / fineDead : 0;
    mxLive = Math.max(2.9 * W * (1 - mfd / mxDead) - 0.226, mxDead);
  }
  const etaM = (Mf, Mx) => { if (!(Mx > 0)) return 0; const r = Mf / Mx; return Mf >= Mx || r > 1 ? 0 : 1 - 2.59 * r + 5.11 * r * r - 3.52 * r * r * r; };
  const etaS = s => { const d = s ** 0.19; return d < 1e-6 ? 0 : Math.min(1, 0.174 / d); };
  const Aa = 133 * sigma ** -0.7913, s15 = sigma ** 1.5, gMax = s15 / (495 + 0.0594 * s15), gamma = gMax * rel ** Aa * Math.exp(Aa * (1 - rel));
  const IR = gamma * (dead.wn * dead.h * etaM(dead.Mf, mxDead) * etaS(dead.silica) + live.wn * live.h * etaM(live.Mf, mxLive) * etaS(live.silica));
  const xi = Math.exp((0.792 + 0.681 * Math.sqrt(sigma)) * (beta + 0.1)) / (192 + 0.2595 * sigma);
  let sink = 0;
  const sinkOf = (c, S, Mo, share) => S.forEach((s, i) => { if (s > 1e-7) sink += share * c.f[i] * Math.exp(-138 / s) * (250 + 1116 * Mo[i]); });
  sinkOf(dead, dS, dM, fd); sinkOf(live, lS, lM, fl);
  sink *= rhoB;
  const R0 = sink > 1e-7 ? IR * xi / sink : 0;
  const C = 7.47 * Math.exp(-0.133 * sigma ** 0.55), B = 0.02526 * sigma ** 0.54, E = 0.715 * Math.exp(-0.000359 * sigma);
  const tr = 384 / sigma;
  Object.assign(bed, {
    burnable: R0 > 0, sigma, rhoB, beta, betaOp, rel, mxDead, mxLive, Mdead: dead.Mf, Mlive: live.Mf, IR, xi, sink, R0, C, B, E,
    relE: rel ** -E, phiSk: 5.275 * beta ** -0.3, tr, hpa: IR * tr * KJM2, depth: model.depth,
  });
  return bed;
}

// The head fire from a fuel bed, midflame wind U (ft/min) at windAngle from upslope (radians) and slope (tan): Rothermel's
// units in, a plain object out (internal).
function headFire(bed, U, tanSlope, windAngle, windLimit) {
  if (!bed.burnable) return { R: 0, phiW: 0, phiS: 0, phiE: 0, UE: 0, dir: 0, limited: false };
  const phiW = U > 1e-7 ? bed.C * U ** bed.B * bed.relE : 0, phiS = bed.phiSk * tanSlope * tanSlope;
  const x = bed.R0 * (phiS + phiW * Math.cos(windAngle)), y = bed.R0 * phiW * Math.sin(windAngle), v = Math.hypot(x, y);
  let R = bed.R0 + v, phiE = v / bed.R0, UE = phiE > 0 ? (phiE / bed.relE / bed.C) ** (1 / bed.B) : 0, limited = false;
  const lim = windLimit === 'andrews' ? 96.8 * Math.cbrt(bed.IR) : windLimit ? 0.9 * bed.IR : Infinity;
  if (UE > lim) { limited = true; UE = lim; phiE = bed.C * lim ** bed.B * bed.relE; R = bed.R0 * (1 + phiE); }
  return { R, phiW, phiS, phiE, UE, dir: v > 0 ? Math.atan2(y, x) : 0, limited };
}

// Anderson's (1983) length-to-breadth ratio from the effective midflame wind (m/s), as BehavePlus: at most 8.
export function lengthToBreadth(wind) {
  const u = wind / MPH;
  return u > 1e-7 ? Math.min(8, 0.936 * Math.exp(0.1147 * u) + 0.461 * Math.exp(-0.0692 * u) - 0.397) : 1;
}
export const eccentricity = lb => (lb > 1 ? Math.sqrt(lb * lb - 1) / lb : 0);
// The rate from the ignition point at angle theta from the head of an ellipse with this head rate and eccentricity.
export const rateAt = (head, e, theta) => head * (1 - e) / (1 - e * Math.cos(theta));

// Byram's (1959) flame length (m) from fireline intensity (kW/m); Thomas' (1963) for crown fires.
export const flameLength = I => (I > 1e-7 * KWM ? FT * 0.45 * (I / KWM) ** 0.46 : 0);
export const crownFlameLength = I => (I > 0 ? FT * 0.2 * (I / KWM) ** (2 / 3) : 0);

// Retardant coverage a fuel needs to hold a fire (L/m^2): the coverage levels air tankers are asked for (NWCG, Interagency
// Aerial Supervision Guide; gallons per 100 square feet, 1 = 0.407 L/m^2), by the fuel group of the original 13 models:
// short grass 1 (FM1), timber with grass and closed timber litter 2 (FM2, FM8), tall grass and hardwood litter 3 (FM3,
// FM9), brush 4 (FM5 to FM7), chaparral and timber with litter and understory 6 (FM4, FM10), slash more than 6 (FM11 to
// FM13: 8 here). Scott and Burgan's 40 by the group they belong to: GR short (1, 2) or tall (3 and up), GS and SH as brush,
// TU as timber understory, TL litter (conifer 2, broadleaf and logs 3), SB as slash. Nothing to burn: 0.
const GALLONS = 3.785411784 / (100 * FT * FT);
export function retardantCoverage(model) {
  const m = fuelModel(model);
  if (!m.burnable) return 0;
  const c = m.code ?? '', n = +c.replace(/^[A-Z]+/, '') || 0, g = c.replace(/[0-9]+$/, '');
  const level = g === 'FM' ? ({ 1: 1, 2: 2, 8: 2, 3: 3, 9: 3, 5: 4, 6: 4, 7: 4, 4: 6, 10: 6 })[n] ?? 8
    : g === 'GR' ? (n <= 2 ? 1 : 3) : g === 'GS' ? 3 : g === 'SH' ? (n >= 5 ? 6 : 4) : g === 'TU' ? 6
    : g === 'TL' ? ([6, 7, 9].includes(n) ? 3 : 2) : g === 'SB' ? 8 : 4;
  return level * GALLONS;
}

// Rothermel's surface fire: model (a code or a model object), env { moisture: { d1, d10, d100, herb, woody } (fractions of
// dry mass), wind (midflame, m/s), slope (rise over run), windAngle (radians from upslope to where the wind blows; 0, up the
// slope), windLimit (false, 'rothermel' or 'andrews') }. Rates m/s, intensities kW/m^2 and kW/m, heat kJ/m^2, times s.
export function rothermel(model, env = {}) {
  const m = fuelModel(model), M = { ...DEFAULT_MOISTURE, ...(env.moisture ?? {}) };
  const bed = fuelBed(m, M);
  const h = headFire(bed, (env.wind ?? 0) / FPM, env.slope ?? 0, env.windAngle ?? 0, env.windLimit ?? false);
  const lb = lengthToBreadth(h.UE * FPM), e = eccentricity(lb);
  const ros = h.R * FPM, back = ros * (1 - e) / (1 + e), flank = (ros + back) / (2 * lb);
  const hpa = bed.burnable ? bed.hpa : 0, I = hpa * ros;
  return {
    burnable: bed.burnable, ros, ros0: (bed.R0 ?? 0) * FPM, backing: back, flanking: flank, direction: h.dir,
    reactionIntensity: (bed.IR ?? 0) * KWM2, heatPerUnitArea: hpa, intensity: I, flame: flameLength(I),
    residence: bed.burnable ? bed.tr * 60 : 0, phiW: h.phiW, phiS: h.phiS, phiE: h.phiE, effectiveWind: h.UE * FPM, windLimited: h.limited,
    lb, eccentricity: e, sigma: bed.burnable ? bed.sigma / FT : 0, packing: bed.beta ?? 0, relativePacking: bed.rel ?? 0,
    mxDead: m.mx, mxLive: bed.mxLive ?? 0, moistureDead: bed.Mdead ?? 0, moistureLive: bed.Mlive ?? 0, cured: bed.cured,
    propagatingFlux: bed.xi ?? 0, heatSink: (bed.sink ?? 0) * KJM2 / FT,
  };
}

// Albini and Baughman (1979), as BehavePlus: the share of the 20-ft wind at midflame. depth: the fuel bed (m); under a canopy
// of cover (0..1), height (m) and base (m; for the crown ratio, else the cover alone sets how much of the space is crown).
export function windAdjustment({ depth = 0.3048, cover = 0, height = 0, base = null } = {}) {
  const Hf = height / FT, ratio = base == null ? null : Math.min(Math.max((height - base) / Math.max(height, 1e-9), 0), 1);
  const f = ratio == null ? cover * Math.PI / 12 : ratio * cover / 3;
  if (cover > 1e-7 && f >= 0.05 && Hf >= 6) return 0.555 / (Math.sqrt(f * Hf) * Math.log((20 + 0.36 * Hf) / (0.13 * Hf)));
  const d = depth / FT;
  return d > 1e-7 ? 1.83 / Math.log((20 + 0.36 * d) / (0.13 * d)) : 1;
}

// Van Wagner (1977): the surface intensity (kW/m) that starts a crown fire under a canopy base this high (m) with this
// foliar moisture (fraction; 1.0 is 100 %), and the spread rate (m/s) a crown of this bulk density (kg/m^3) needs to run.
export const crownInitiation = (base, foliar) => (0.010 * Math.max(base, 0.1) * (460 + 25.9 * Math.max(foliar * 100, 30))) ** 1.5;
export const crownCriticalRate = density => (density > 1e-7 ? 3.0 / density / 60 : Infinity);
// Rothermel (1991): an active crown fire's rate (m/s), 3.34 times fuel model 10's at 0.4 times the 20-ft wind (m/s) on flat
// ground; its length-to-breadth ratio 1 + 0.125 U20 (mi/h).
export function crownSpreadRate(moisture, wind20) { return 3.34 * rothermel('FM10', { moisture, wind: 0.4 * wind20 }).ros; }
export const crownLengthToBreadth = wind20 => 1 + 0.125 * Math.max(wind20, 0) / MPH;

// The crown fire a surface fire would make (Rothermel's method in BehavePlus): surface (a rothermel() result), canopy
// { base, density, height } (m, kg/m^3, m), foliar moisture (fraction), moisture (for fuel model 10), wind20 (m/s). type is
// 'surface', 'torch' (passive) or 'crown' (active); conditional: an active crown fire could run here if it started.
export function crownFire({ surface, canopy, foliar = 1, moisture, wind20 = 0 }) {
  const I0 = crownInitiation(canopy.base, foliar), Rcrit = crownCriticalRate(canopy.density), ros = crownSpreadRate(moisture, wind20);
  const load = canopy.density * Math.max(canopy.height - canopy.base, 0);
  const starts = surface.intensity >= I0, active = ros >= Rcrit;
  const R0 = surface.heatPerUnitArea > 0 ? I0 / surface.heatPerUnitArea : Infinity;
  const cfb = starts ? 1 - Math.exp(-0.23 * Math.max(surface.ros - R0, 0) * 60) : 0;
  const type = starts ? (active ? 'crown' : 'torch') : 'surface';
  const intensity = type === 'crown' ? ros * (surface.heatPerUnitArea + load * CANOPY_HEAT) : type === 'torch' ? surface.ros * (surface.heatPerUnitArea + cfb * load * CANOPY_HEAT) : surface.intensity;
  return {
    type, conditional: !starts && active, initiation: I0, criticalRate: Rcrit, ros, lb: crownLengthToBreadth(wind20), canopyLoad: load, cfb,
    transitionRatio: surface.intensity / I0, activeRatio: ros / Rcrit, intensity, flame: type === 'surface' ? surface.flame : crownFlameLength(intensity),
    crownIntensity: ros * (surface.heatPerUnitArea + load * CANOPY_HEAT),
  };
}

// Schroeder (1969), as BehavePlus' Ignite: the chance (0..1) that an ember lighting on fine fuel of this 1-h moisture
// (fraction) ignites it, at this air temperature (C) and shade (0..1; the sun heats unshaded fuel by up to 25 F).
export function ignitionProbability(d1, airTemperature = 25, shade = 0) {
  const T = airTemperature + (25 - 20 * shade) * 5 / 9, M = d1;
  const Q = Math.min(144.51 - 0.266 * T - 0.00058 * T * T - T * M + 18.54 * (1 - Math.exp(-15.1 * M)) + 640 * M, 400);
  const x = 0.1 * (400 - Q);
  return Math.min(Math.max(0.000048 * x ** 4.3 / 50, 0), 1);
}

// Albini (1979, as BehavePlus): how far (m) a firebrand lofted to height (m) drifts over flat ground in this 20-ft wind
// (m/s) past a canopy of this height (m).
export function spotDistance(height, wind20, cover) {
  const z = height / FT, U = wind20 / MPH;
  if (!(z > 1e-7) || !(U > 1e-7)) return 0;
  const Hc = Math.max(cover / FT, 2.2 * z ** 0.337 - 4);
  if (!(Hc > 1e-7)) return 0;
  return MILE * Math.max(0, 0.000718 * U * Math.sqrt(Hc) * (0.362 + Math.sqrt(z / Hc) / 2 * Math.log(z / Hc)));
}

function hash01(...ints) {
  let h = 0x811c9dc5;
  for (const v of ints) { h = Math.imul(h ^ (v | 0), 0x01000193); h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15; }
  return (h >>> 0) / 4294967296;
}

// A binary min-heap of (time, cell) pairs in typed arrays. grown(entries), if given, is told before the heap grows to hold
// that many (an op's count of them).
function makeHeap(grown) {
  let T = new Float64Array(1024), C = new Int32Array(1024), n = 0;
  return {
    get size() { return n; }, get topT() { return T[0]; }, get topC() { return C[0]; },
    clear() { n = 0; },
    push(t, c) {
      if (n === T.length) { grown?.(n * 2); const T2 = new Float64Array(n * 2), C2 = new Int32Array(n * 2); T2.set(T); C2.set(C); T = T2; C = C2; }
      let i = n++;
      while (i > 0) { const p = (i - 1) >> 1; if (T[p] <= t) break; T[i] = T[p]; C[i] = C[p]; i = p; }
      T[i] = t; C[i] = c;
    },
    pop() {
      const t = T[--n], c = C[n];
      let i = 0;
      for (;;) {
        let k = 2 * i + 1; if (k >= n) break;
        if (k + 1 < n && T[k + 1] < T[k]) k++;
        if (T[k] >= t) break;
        T[i] = T[k]; C[i] = C[k]; i = k;
      }
      T[i] = t; C[i] = c;
    },
  };
}

// The stencil: every move (a, b) with |a|, |b| <= r and no common factor, sorted by angle, with the cells its straight line
// from centre to centre crosses (offsets and shares of its length) and the pairs it squeezes between at a corner.
function makeStencil(r, nx) {
  const gcd = (a, b) => (b ? gcd(b, a % b) : a), dirs = [];
  for (let b = -r; b <= r; b++) for (let a = -r; a <= r; a++) if ((a || b) && gcd(Math.abs(a), Math.abs(b)) === 1) dirs.push([a, b]);
  dirs.sort((p, q) => Math.atan2(p[1], p[0]) - Math.atan2(q[1], q[0]));
  return dirs.map(([a, b]) => {
    const cross = [];
    for (let k = 0; k < Math.abs(a); k++) cross.push([(k + 0.5) / Math.abs(a), 'x']);
    for (let k = 0; k < Math.abs(b); k++) cross.push([(k + 0.5) / Math.abs(b), 'z']);
    cross.sort((p, q) => p[0] - q[0]);
    const segs = [], fr = [], sq = [], sa = Math.sign(a), sb = Math.sign(b);
    let cx = 0, cz = 0, s0 = 0;
    for (let k = 0; k < cross.length; k++) {
      const s = cross[k][0];
      segs.push(cz * nx + cx); fr.push(s - s0); s0 = s;
      if (k + 1 < cross.length && Math.abs(cross[k + 1][0] - s) < 1e-12) {   // a corner: both at once
        sq.push((cz) * nx + cx + sa, (cz + sb) * nx + cx);
        cx += sa; cz += sb; k++;
      } else if (cross[k][1] === 'x') cx += sa; else cz += sb;
    }
    segs.push(cz * nx + cx); fr.push(1 - s0);
    const len = Math.hypot(a, b);
    return { a, b, ux: a / len, uz: b / len, len, off: b * nx + a, segs: Int32Array.from(segs), fr: Float64Array.from(fr), sq: Int32Array.from(sq) };
  });
}

// A live fire over a grid for a page or an op. o: { nx, nz, dx, origin: [x0, z0] (the grid's corner; cell (i, k) is centred
// at x0 + (i + 0.5) dx, z0 + (k + 0.5) dx), height (Float32Array nx*nz, ground y; default flat), fuel (Uint8Array of indices
// into models; default all 0), models (codes or model objects; include a non-burnable one such as 'NB9' for roads, rock,
// water), canopy?: { base, density, cover, height } (Float32Array per cell; m, kg/m^3, 0..1, m; without cover the wind is
// reduced as in the open), moisture { d1, d10, d100, herb, woody, foliar } (fractions), wind { speed (m/s at 20 ft, 6.1 m),
// toward (radians in the x-z plane from +x toward +z: where the wind blows) }, windReduction (midflame share of the 20-ft
// wind; default per cell, Albini and Baughman), windLimit, stencil (8, 16, 32), reach (cells a straight line from an
// earlier cell may run, 0 for the stencil alone; default 8), brands (firebrands per torching cell, on average; twice for
// crowning), crownResidence (s a torching or crowning cell keeps burning; default 60), airTemperature (C), seed, events
// (false: advance keeps no list of what happened and returns an empty one; default true), mem (an op's node account,
// { reserve(values, what) }: a heap's growth past two entries a cell, which the op's own count (spreadArrays) covers, is
// counted on it before it is made; default none) }.
export function createSpread(o) {
  const nx = o.nx, nz = o.nz, dx = o.dx, N = nx * nz;
  if (!(Number.isInteger(nx) && nx > 0 && Number.isInteger(nz) && nz > 0) || !(dx > 0)) throw new Error(`createSpread needs whole nx, nz > 0 and dx > 0, got ${nx}, ${nz}, ${dx}.`);
  const [x0, z0] = o.origin ?? [0, 0];
  const H = o.height ?? new Float32Array(N);
  if (H.length !== N) throw new Error(`height has ${H.length} cells, the grid ${N}.`);
  const models = (o.models ?? []).map(fuelModel);
  if (!models.length) throw new Error("createSpread needs models: codes such as ['TL8', 'NB9'] or model objects.");
  if (o.fuel && o.fuel.length !== N) throw new Error(`fuel has ${o.fuel.length} cells, the grid ${N}.`);
  if (o.fuel) for (let i = 0; i < N; i++) { const v = o.fuel[i]; if (!(Number.isInteger(v) && v >= 0 && v < models.length)) throw new Error(`Cell ${i} names fuel model ${v}; there are ${models.length} models (indices 0..${models.length - 1}).`); }
  const fuel = o.fuel ? Uint8Array.from(o.fuel) : new Uint8Array(N);
  const can = o.canopy ?? {}, cb = can.base ?? null, cd = can.density ?? null, cc = can.cover ?? null, ch = can.height ?? null;
  for (const [k, a] of Object.entries({ base: cb, density: cd, cover: cc, height: ch })) if (a && a.length !== N) throw new Error(`canopy.${k} has ${a.length} cells, the grid ${N}.`);
  const moisture = { ...DEFAULT_MOISTURE, ...(o.moisture ?? {}) }, wind = { speed: 0, toward: 0, ...(o.wind ?? {}) };
  const windLimit = o.windLimit === true ? 'rothermel' : o.windLimit ?? false;
  const R = { 8: 1, 16: 2, 32: 3 }[o.stencil ?? 16];
  if (!R) throw new Error(`stencil is 8, 16 or 32, got ${o.stencil}.`);
  const reach = o.reach ?? 8, seed = o.seed ?? 0, brands = o.brands ?? 0.25, crownResidence = o.crownResidence ?? 60, airT = o.airTemperature ?? 25;
  const dirs = makeStencil(R, nx), D = dirs.length;

  // per cell, fixed: the ground's gradient, the canopy, the wind's reduction to midflame
  const gx = new Float32Array(N), gz = new Float32Array(N);
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
    const c = k * nx + i, l = i > 0 ? c - 1 : c, r = i < nx - 1 ? c + 1 : c, b = k > 0 ? c - nx : c, f = k < nz - 1 ? c + nx : c;
    gx[c] = r > l ? (H[r] - H[l]) / ((r - l) * dx) : 0; gz[c] = f > b ? (H[f] - H[b]) / (((f - b) / nx) * dx) : 0;
  }
  const hasCanopy = new Uint8Array(N), CFL = new Float32Array(N), Rcrit = new Float32Array(N), I0 = new Float32Array(N), waf = new Float32Array(N);
  for (let c = 0; c < N; c++) {
    const base = cb ? cb[c] : 0, top = ch ? ch[c] : 0;
    hasCanopy[c] = top > base && top > 0 && (!cc || cc[c] > 0) ? 1 : 0;
    CFL[c] = hasCanopy[c] && cd ? cd[c] * (top - base) : 0;
    Rcrit[c] = hasCanopy[c] && cd ? crownCriticalRate(cd[c]) : Infinity;
    waf[c] = typeof o.windReduction === 'number' ? o.windReduction : windAdjustment({ depth: models[fuel[c]].depth, cover: cc ? cc[c] : 0, height: top, base: cb ? base : null });
  }
  const noFuel = new Uint8Array(N), doused = new Uint8Array(N);   // (doused: burnt or burning cells a retardant put out)

  // per cell, from the weather: its surface ellipse (K1 = head rate x (1 - e); 0 where nothing burns), its heat per unit area
  const K1 = new Float32Array(N), E = new Float32Array(N), HX = new Float32Array(N), HZ = new Float32Array(N), HPA = new Float32Array(N), TR = new Float32Array(N);
  let beds = [], crownRos = 0, crownE = 0, crownK1 = 0, wx = 1, wz = 0;
  function weather() {
    beds = models.map(m => fuelBed(m, moisture));
    crownRos = crownSpreadRate(moisture, wind.speed); crownE = eccentricity(crownLengthToBreadth(wind.speed)); crownK1 = crownRos * (1 - crownE);
    wx = Math.cos(wind.toward); wz = Math.sin(wind.toward);
    for (let c = 0; c < N; c++) I0[c] = hasCanopy[c] ? crownInitiation(cb ? cb[c] : 0, moisture.foliar) : Infinity;
  }
  function ellipses(from = 0, to = N) {
    for (let c = from; c < to; c++) {
      const bed = beds[fuel[c]];
      if (noFuel[c] || !bed.burnable) { K1[c] = 0; E[c] = 0; HX[c] = 1; HZ[c] = 0; HPA[c] = 0; TR[c] = 0; continue; }
      const U = wind.speed * waf[c] / FPM, R0 = bed.R0;
      const phiW = U > 1e-7 ? bed.C * U ** bed.B * bed.relE : 0, g = Math.hypot(gx[c], gz[c]), ks = bed.phiSk * g;
      const vx = R0 * (phiW * wx + ks * gx[c]), vz = R0 * (phiW * wz + ks * gz[c]), v = Math.hypot(vx, vz);
      let Rh = R0 + v, UE = v > 0 ? (v / R0 / bed.relE / bed.C) ** (1 / bed.B) : 0;
      const lim = windLimit === 'andrews' ? 96.8 * Math.cbrt(bed.IR) : windLimit ? 0.9 * bed.IR : Infinity;
      if (UE > lim) { UE = lim; Rh = R0 * (1 + bed.C * lim ** bed.B * bed.relE); }
      const e = eccentricity(lengthToBreadth(UE * FPM));
      K1[c] = Rh * FPM * (1 - e); E[c] = e; HX[c] = v > 0 ? vx / v : 1; HZ[c] = v > 0 ? vz / v : 0; HPA[c] = bed.hpa; TR[c] = bed.tr * 60;
    }
  }
  // the rate (m/s along the ground) out of cell c in direction (ux, uz), and the fire's type there (0 surface, 1 torching,
  // 2 crowning): the surface ellipse's rate unless its intensity starts the crown; then the crown's where it can run
  const surfaceRate = (c, ux, uz) => K1[c] / (1 - E[c] * (ux * HX[c] + uz * HZ[c]));
  function rateAt(c, ux, uz) {
    const k1 = K1[c];
    if (k1 === 0) return 0;
    const rs = k1 / (1 - E[c] * (ux * HX[c] + uz * HZ[c]));
    if (HPA[c] * rs < I0[c]) return rs;
    const rc = crownK1 / (1 - crownE * (ux * wx + uz * wz));
    return rc >= Rcrit[c] && rc > rs ? rc : rs;
  }
  function typeAt(c, ux, uz) {
    const rs = surfaceRate(c, ux, uz);
    if (!(HPA[c] * rs >= I0[c])) return 0;
    return crownK1 / (1 - crownE * (ux * wx + uz * wz)) >= Rcrit[c] ? 2 : 1;
  }
  weather(); ellipses();

  // the fire
  const state = new Uint8Array(N), arrival = new Float32Array(N).fill(Infinity), intensity = new Float32Array(N), flame = new Float32Array(N);
  const crown = new Uint8Array(N), residence = new Float32Array(N), severity = new Float32Array(N), ros = new Float32Array(N);
  const tent = new Float64Array(N).fill(Infinity), sched = new Float64Array(N).fill(Infinity), schedVia = new Uint8Array(N);
  const via = new Uint8Array(N), from = new Int32Array(N).fill(-1);
  // (from an op, a heap's growth past two entries a cell (stale entries and many ignitions or spot fires) is counted first:
  // the new arrays, three values an entry)
  const grown = what => (o.mem ? entries => { if (entries > 2 * N) o.mem.reserve(3 * entries, `the fire's ${what} (${entries} entries, past two a cell)`); } : null);
  const heap = makeHeap(grown('heap of arrivals')), outs = makeHeap(grown('heap of cells burning out'));
  const keepEvents = o.events !== false, NO_EVENTS = { push() {} };
  let time = 0, epoch = -Infinity, spots = 0, brandQueue = [];   // epoch: when the weather or fuel last changed
  const cx = c => x0 + ((c % nx) + 0.5) * dx, cz = c => z0 + (Math.floor(c / nx) + 0.5) * dx;
  const cellAt = (x, z) => { const i = Math.floor((x - x0) / dx), k = Math.floor((z - z0) / dx); return i >= 0 && i < nx && k >= 0 && k < nz ? k * nx + i : -1; };

  // the time (s) to cross from cell i along stencil direction d; Infinity if blocked
  function travel(i, d) {
    const q = dirs[d], j = i + q.off, rise = H[j] - H[i];
    let s = 0;
    for (let k = 0; k < q.segs.length; k++) { const r = rateAt(i + q.segs[k], q.ux, q.uz); if (!(r > 0)) return Infinity; s += q.fr[k] / r; }
    for (let k = 0; k < q.sq.length; k += 2) if (K1[i + q.sq[k]] === 0 && K1[i + q.sq[k + 1]] === 0) return Infinity;
    return Math.sqrt(q.len * q.len * dx * dx + rise * rise) * s;
  }
  // the time (s) along the straight line from cell a's centre to cell j's (any angle), through the cells it crosses
  function travelLine(a, j) {
    const ai = a % nx, ak = (a - ai) / nx, A = (j % nx) - ai, B = (j - (j % nx)) / nx - ak;
    const nA = Math.abs(A), nB = Math.abs(B), len = Math.hypot(A, B), ux = A / len, uz = B / len, sa = Math.sign(A), sb = Math.sign(B) * nx;
    let c = a, kx = 0, kz = 0, s0 = 0, s = 0;
    for (;;) {
      // the next crossing: x at (kx + 1/2) / nA, z at (kz + 1/2) / nB (compared in integers: corners exactly)
      const left = kx < nA ? (2 * kx + 1) * nB : Infinity, right = kz < nB ? (2 * kz + 1) * nA : Infinity;
      if (left === Infinity && right === Infinity) break;
      const at = left <= right ? (kx + 0.5) / nA : (kz + 0.5) / nB, r = rateAt(c, ux, uz);
      if (!(r > 0)) return Infinity;
      s += (at - s0) / r; s0 = at;
      if (left === right) { if (K1[c + sa] === 0 && K1[c + sb] === 0) return Infinity; c += sa + sb; kx++; kz++; }
      else if (left < right) { c += sa; kx++; } else { c += sb; kz++; }
    }
    const r = rateAt(j, ux, uz);
    if (!(r > 0)) return Infinity;
    s += (1 - s0) / r;
    const rise = H[j] - H[a];
    return Math.sqrt(len * len * dx * dx + rise * rise) * s;
  }
  const inGrid = (c, d) => { const i = (c % nx) + dirs[d].a, k = Math.floor(c / nx) + dirs[d].b; return i >= 0 && i < nx && k >= 0 && k < nz; };
  const near = (a, j) => Math.abs((a % nx) - (j % nx)) <= reach && Math.abs(Math.floor(a / nx) - Math.floor(j / nx)) <= reach;

  function burn(c, t, ev) {
    state[c] = 1; arrival[c] = t;
    // the direction the fire came from (the head's, where it was lit)
    let ux = HX[c], uz = HZ[c];
    if (from[c] >= 0) { const a = from[c], A = (c % nx) - (a % nx), B = Math.floor(c / nx) - Math.floor(a / nx), l = Math.hypot(A, B); ux = A / l; uz = B / l; }
    const cl = typeAt(c, ux, uz), r = rateAt(c, ux, uz), rs = surfaceRate(c, ux, uz), hpa = HPA[c];
    let I, L, cfb = 0;
    if (cl === 0) { I = hpa * rs; L = flameLength(I); }
    else if (cl === 1) { cfb = 1 - Math.exp(-0.23 * Math.max(rs - I0[c] / hpa, 0) * 60); I = (hpa + cfb * CFL[c] * CANOPY_HEAT) * rs; L = crownFlameLength(I); }
    else { I = (hpa + CFL[c] * CANOPY_HEAT) * r; L = crownFlameLength(I); }
    intensity[c] = I; flame[c] = L; crown[c] = cl; ros[c] = r;
    residence[c] = cl ? Math.max(TR[c], crownResidence) : TR[c];
    let sev;
    if (cl === 2) sev = 1;
    else if (cl === 1) sev = 0.6 + 0.4 * cfb;
    else {
      sev = 0.6 * Math.min(1, L / 2.4);
      if (hasCanopy[c]) {   // Van Wagner's (1973) scorch height, as BehavePlus: how much of the crown it browns
        const TF = airT * 9 / 5 + 32, Ib = I / KWM, Um = wind.speed * waf[c] / MPH, base = cb ? cb[c] : 0;
        const hs = FT * 63 / (140 - TF) * Ib ** (7 / 6) / Math.sqrt(Ib + Um * Um * Um);
        sev = Math.max(sev, 0.6 * Math.min(Math.max((hs - base) / (ch[c] - base), 0), 1));
      }
    }
    severity[c] = sev;
    if (via[c] === 2) spots++;
    ev.push({ cell: c, x: cx(c), z: cz(c), t, kind: via[c] === 2 ? 'spot' : cl === 2 ? 'crown' : cl === 1 ? 'torch' : 'surface' });
    if (cl) brandQueue.push(c);
    outs.push(t + residence[c], c);
    // to each neighbour: along the stencil from here, or in a straight line from where the fire came to this cell from
    const a = from[c];
    for (let k = 0; k < D; k++) {
      if (!inGrid(c, k)) continue;
      const j = c + dirs[k].off;
      if (state[j] !== 0) continue;
      let tt = t + travel(c, k), src = c;
      if (a >= 0 && reach > 0 && tent[a] >= epoch && near(a, j)) { const t2 = Math.max(tent[a] + travelLine(a, j), t); if (t2 < tt) { tt = t2; src = a; } }   // never before now: events stay in order
      if (tt < tent[j]) { tent[j] = tt; from[j] = src; via[j] = 0; heap.push(tt, j); }
    }
  }

  function advance(t) {
    const ev = keepEvents ? [] : NO_EVENTS;
    for (;;) {
      while (heap.size && (state[heap.topC] !== 0 || heap.topT > tent[heap.topC] || K1[heap.topC] === 0)) heap.pop();
      const tS = heap.size ? heap.topT : Infinity, tB = outs.size ? outs.topT : Infinity;
      if (Math.min(tS, tB) > t) break;
      if (tB <= tS) { const c = outs.topC; outs.pop(); if (state[c] === 1) { state[c] = 2; ev.push({ cell: c, x: cx(c), z: cz(c), t: tB, kind: 'out' }); } }
      else { const c = heap.topC; heap.pop(); burn(c, tS, ev); }
    }
    if (t > time) time = t;
    return keepEvents ? ev : [];
  }

  function start(c, t, how) {
    if (t < sched[c]) { sched[c] = t; schedVia[c] = how; }
    if (t < tent[c]) { tent[c] = t; from[c] = -1; via[c] = how; heap.push(t, c); }
  }
  // light the cell at (x, z) at time t (not before the last advance); its index, or -1 outside or where nothing burns
  function ignite(x, z, t = time) {
    const c = cellAt(x, z);
    if (c < 0 || K1[c] === 0 || state[c] !== 0) return -1;
    start(c, Math.max(t, time), 1);
    return c;
  }
  // an ember lands at (x, z) at time t: it lights the cell with Schroeder's probability (the same every run for a seed)
  function spot(x, z, t = time) {
    const c = cellAt(x, z);
    if (c < 0) return null;
    t = Math.max(t, time);
    const p = ignitionProbability(moisture.d1, airT, cc ? cc[c] : 0);
    const ignited = K1[c] > 0 && state[c] === 0 && hash01(seed, c, Math.round(t * 1000), 0x5b07) < p;
    if (ignited) start(c, t, 2);
    return { cell: c, p, ignited };
  }

  // firebrands from the cells that torched or crowned since the last call (see the header for the model): a list of them, or
  // with each, each handed to each(brand) as it is made and none kept (an op's spot fires, in the same order); before(n), if
  // given, is told how many a cell sends before they are made (an op's count of them)
  function firebrands(each, before) {
    const out = [], U = wind.speed, put = each ?? (b => out.push(b));
    for (const c of brandQueue) {
      const n = Math.floor(brands * (crown[c] === 2 ? 2 : 1) + hash01(seed, c, 0xb4a2));
      if (!n) continue;
      before?.(n);
      const top = ch ? ch[c] : 0, loft = 4.24 * flame[c] + top / 2, far = spotDistance(loft, U, top), x = cx(c), z = cz(c);
      for (let k = 0; k < n; k++) {
        const dist = far * (0.2 + 0.8 * hash01(seed, c, k, 1)), ang = wind.toward + (hash01(seed, c, k, 2) - 0.5) * (20 * Math.PI / 180);
        put({ cell: c, from: [x, H[c] + Math.max(top, flame[c]), z], to: [x + dist * Math.cos(ang), z + dist * Math.sin(ang)], t: arrival[c], land: arrival[c] + loft / 10 + dist / Math.max(U, 0.5), height: loft });
      }
    }
    brandQueue = [];
    return out;
  }

  // new weather or fuel: rates change from now; a front part way across a move keeps the share it has covered
  function rebuild(change) {
    const now = time, J = [], Dd = [], P = [];
    for (let j = 0; j < N; j++) {
      if (state[j] !== 0) continue;
      const ji = j % nx, jk = Math.floor(j / nx);
      for (let d = 0; d < D; d++) {
        const i0 = ji - dirs[d].a, k0 = jk - dirs[d].b;
        if (i0 < 0 || i0 >= nx || k0 < 0 || k0 >= nz) continue;
        const i = k0 * nx + i0;
        if (state[i] === 0 || doused[i]) continue;
        const old = travel(i, d);
        const p = old < Infinity ? Math.min(Math.max((now - arrival[i]) / old, 0), 1) : state[i] === 1 ? 0 : -1;
        if (p >= 0) { J.push(j); Dd.push(d); P.push(p); }
      }
    }
    change();
    epoch = now;   // straight lines from cells lit before now would carry the new rates back in time
    for (let j = 0; j < N; j++) if (state[j] === 0) { tent[j] = sched[j]; via[j] = schedVia[j]; from[j] = -1; }
    for (let k = 0; k < J.length; k++) {
      const j = J[k], d = Dd[k], i = j - dirs[d].off, tt = travel(i, d);
      if (tt < Infinity) { const v = now + (1 - P[k]) * tt; if (v < tent[j]) { tent[j] = v; from[j] = i; via[j] = 0; } }
    }
    heap.clear();
    for (let j = 0; j < N; j++) if (state[j] === 0 && tent[j] < Infinity) heap.push(tent[j], j);
  }
  function setWind(w) { rebuild(() => { Object.assign(wind, w); weather(); ellipses(); }); }
  function setMoisture(m) { rebuild(() => { Object.assign(moisture, m); weather(); ellipses(); }); }
  // a dug break: unburnt cells within width / 2 of the polyline ([[x, z], ...]) lose their fuel (at least a cell wide)
  function removeFuel(line, width = dx) {
    if (!line?.length) return 0;
    const h = Math.max(width, dx) / 2, cells = [];
    for (let c = 0; c < N; c++) {
      if (state[c] !== 0 || noFuel[c]) continue;
      const px = cx(c), pz = cz(c);
      for (let k = 0; k < Math.max(line.length - 1, 1); k++) {
        const [ax, az] = line[k], [bx, bz] = line[Math.min(k + 1, line.length - 1)], ex = bx - ax, ez = bz - az, l2 = ex * ex + ez * ez;
        const s = l2 > 0 ? Math.min(Math.max(((px - ax) * ex + (pz - az) * ez) / l2, 0), 1) : 0;
        if (Math.hypot(px - ax - s * ex, pz - az - s * ez) <= h + 1e-9) { cells.push(c); break; }
      }
    }
    if (cells.length) rebuild(() => { for (const c of cells) { noFuel[c] = 1; ellipses(c, c + 1); } });
    return cells.length;
  }

  // retardant (or water) laid on the grid: coverage in L/m^2 per cell (a Float32Array of N, or [{ cell, coverage }]). A cell
  // that gets the coverage its fuel needs (retardantCoverage) stops the fire: unburnt, it can no longer burn (the line holds
  // as a break does); burning, it is put out at time t, and neither it nor a burnt cell covered sends the fire on (moves
  // under way from them are dropped). Thinner coverage does nothing here. Returns { held, out: the 'out' events }.
  const need = models.map(retardantCoverage);
  function suppress(coverage, t = time) {
    const held = [], out = [];
    let cut = 0;
    const each = (c, L) => {
      if (!(c >= 0 && c < N) || !(L > 0) || noFuel[c] || doused[c] || L < need[fuel[c]] || need[fuel[c]] === 0) return;
      if (state[c] === 0) held.push(c);
      else {
        doused[c] = 1; cut++;
        if (state[c] === 1) { state[c] = 2; residence[c] = Math.max(0, t - arrival[c]); out.push({ cell: c, x: cx(c), z: cz(c), t, kind: 'out' }); }
      }
    };
    if (ArrayBuffer.isView(coverage)) { for (let c = 0; c < N; c++) if (coverage[c] > 0) each(c, coverage[c]); }
    else for (const e of coverage ?? []) each(e.cell, e.coverage);
    if (held.length || cut) rebuild(() => { for (const c of held) { noFuel[c] = 1; ellipses(c, c + 1); } });
    return { held: held.length, out };
  }

  return {
    nx, nz, dx, origin: [x0, z0], models, directions: D,
    state, arrival, intensity, flame, crown, residence, severity, ros,
    get time() { return time; }, get spots() { return spots; }, get crownRate() { return crownRos; },
    get moisture() { return { ...moisture }; }, get wind() { return { ...wind }; },
    cellAt, center: c => [cx(c), cz(c)],
    rate: (c, angle) => rateAt(c, Math.cos(angle), Math.sin(angle)),
    ignite, advance, spot, firebrands, setWind, setMoisture, removeFuel, suppress, doused,
  };
}
