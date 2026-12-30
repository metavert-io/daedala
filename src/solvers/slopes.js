// How steep a windy sea's surface is, and which waves make it so (plain JS; browser-safe: import from 'daedala/nodes/sea').
//
// coxMunk(wind)                    the mean square slopes of a clean sea along and across a wind of so many m/s, 12.5 m up, over every
//                                  wave there is (Cox and Munk 1954, "Measurement of the roughness of the sea surface from photographs of
//                                  the sun's glitter", J. Opt. Soc. Am. 44: 838)
// slopeShare(wind, fetch, from, to)  the share of them, { up, cross }, that waves `from` m down to `to` m long carry, by the spectrum of
//                                  Elfouhaily, Chapron, Katsaros and Vandemark 1997 (J. Geophys. Res. 102: 15781), long and short waves
//                                  and their spread about the wind. Its own total at 7 m/s and an open fetch is 12 % over Cox and Munk's,
//                                  so it is used for shares, theirs for the amount.
// measuredSpectrum(wind, fetch)     that spectrum itself: its curvature and its spread about the wind at a wavenumber
export function coxMunk(wind) {
  const U = Math.max(wind, 0);
  const up = 3.16e-3 * U, cross = 0.003 + 1.92e-3 * U;
  return { up, cross, total: up + cross };
}

const G = 9.82, KM = 370, CM = 0.23, TAU = Math.PI * 2;   // (gravity; the slowest wave's wavenumber, rad/m, and speed, m/s: the paper's)
/** The spectrum for a wind (m/s) and fetch (m): { kp, at(k) -> { B, spread } }: its peak (rad/m), and at a wavenumber its curvature
 *  spectrum (over ln k its integral is the mean square slope) and how far it leans to the wind: 1 + spread cos 2 angle about it. */
export function measuredSpectrum(wind, fetch = Infinity) {
  const U = Math.max(wind, 0.5), age = Number.isFinite(fetch) ? Math.min(5, 0.84 * Math.tanh((G * fetch / (U * U) / 2.2e4) ** 0.4) ** -0.75) : 0.84;
  const ustar = Math.sqrt(0.00144) * U, kp = G / (U * U) * age * age, cp = Math.sqrt(G / kp);
  const gam = age <= 1 ? 1.7 : 1.7 + 6 * Math.log10(age), sig = 0.08 * (1 + 4 / age ** 3), ap = 0.006 * Math.sqrt(age), am = 0.01 * (1 + (ustar <= CM ? 1 : 3) * Math.log(ustar / CM));
  return { kp, at: k => {
    const c = Math.sqrt(G / k * (1 + (k / KM) ** 2)), q = Math.sqrt(k / kp);
    const peak = Math.exp(-1.25 * (kp / k) ** 2) * gam ** Math.exp(-((q - 1) ** 2) / (2 * sig * sig));
    return { B: Math.max(0, 0.5 * peak * (ap * cp / c * Math.exp(-age / Math.sqrt(10) * (q - 1)) + am * CM / c * Math.exp(-0.25 * (k / KM - 1) ** 2))), spread: Math.tanh(Math.LN2 / 4 + 4 * (c / cp) ** 2.5 + 0.13 * ustar / CM * (CM / c) ** 2.5) };
  } };
}
/** The spectrum's mean square slopes between two wavelengths (m, longest first): { up, cross }. */
export function spectrumSlopes(wind, fetch = Infinity, from = Infinity, to = 0) {
  const sp = measuredSpectrum(wind, fetch), a = Math.max(TAU / from, sp.kp / 10), b = Math.min(TAU / Math.max(to, 1e-9), 2e4), n = 2000, r = Math.log(b / a) / n;
  let up = 0, cross = 0;
  if (b > a) for (let i = 0; i < n; i++) { const { B, spread } = sp.at(a * Math.exp((i + 0.5) * r)); up += B * r * (1 + spread / 2) / 2; cross += B * r * (1 - spread / 2) / 2; }
  return { up, cross };
}
export function slopeShare(wind, fetch, from, to) {
  const all = spectrumSlopes(wind, fetch), part = spectrumSlopes(wind, fetch, from, to);
  return { up: part.up / all.up, cross: part.cross / all.cross };
}
