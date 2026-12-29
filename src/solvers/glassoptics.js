// The colour of glass, hot and cold, from its absorption spectrum. One table decides both what a glass lets through and how it
// glows: a body gives out light only at the wavelengths it takes in (Kirchhoff), so the glow of a layer is Planck's black
// body times the share it absorbs. Clear glass hardly glows; a layer of cobalt blue at the same heat glows orange.
// Plain JavaScript (Node, workers and pages); the tables for a page's shaders come from createGlassOptics.
//
// GLASSES: { clear, cobalt, orange, white }, each { doc, absorb(nm, celsius) -> 1/m }, measured (glassdata.js says where). Add your
// own: any object of that shape works.
// spectrum(glass, celsius) -> absorption (1/m) at LAMBDA (380 to 780 nm, every 10).
// transmitted(glass, metres, celsius) -> linear sRGB share of white light (a `white` of 5000 K) that gets through.
// glowing(glass, metres, celsius) -> linear sRGB radiance (cd/m^2 on the luminance scale) the layer gives out, unscattered.
// blackbody(celsius) -> the same for a body that absorbs everything (a furnace's mouth).
// sheetEmissivity(metres, celsius) -> how well a sheet of clear glass radiates, 0..1 (thin glass is half transparent to its own heat).
// coolingWall({ thickness, from, emissivity, air }) -> (seconds) -> degrees C: a wall losing heat from both sides.
// viscosity(celsius) -> Pa s, a standard soda-lime (a VFT fit); studioViscosity(celsius) -> the softer one that studios blow, as measured.
// shareBelow(um K) -> the share of a black body's heat that lies below a wavelength (times its temperature).
// createGlassOptics(THREE, tsl, glasses, { cells, temps }) -> { names, tables, pass(name, metres, celsius) -> vec3, glow(name, metres, celsius) ->
//   vec3, fill(name, glass), dispose() }: TSL lookups for daedala/nodes/glass (needs three/tsl passed as `tsl`). glasses: names out of GLASSES,
//   or { name, glass }: a place of that name with this glass in it for now (a name, or one's own object), which fill puts another into while
//   the page runs: whatever is drawn with it changes colour, and no shader is made anew.
//   { name, glass, mixed: n }: a place for two glasses, and for their mixtures in n steps (2 to 64) from the one to the other: fill(name, glass, other), and pass and glow take a fourth thing, how much of what lies there is
//   the other one, 0 to 1 (to the nearest step). Light that crosses so much of each, lying in layers or mixed through and through, comes out the same. Without an `other` all of it is the first, whatever share is asked for.
// mixture(glass, other, share) -> such a mixture as a glass of its own.
import { CLEAR, COBALT, COPPER, GOLD, ORANGE, WHITE } from './glassdata.js';
import { refuse } from './options.js';

export const LAMBDA = Array.from({ length: 41 }, (_, i) => 380 + i * 10);

// ---------------------------------------------------------------- the eye and the black body
// The CIE 1931 colour matching functions, 2 degrees, as published (380 to 780 nm, every 10). The table and not one of the smooth fits to it: from 680 nm on those are too low by half
// and more, which nobody sees by day, and which is all that a fire sends through a blue glass
const EYE = `.001368 .000039 .00645  .004243 .00012 .02005  .01431 .000396 .06785  .04351 .00121 .2074  .13438 .004 .6456  .2839 .0116 1.3856  .34828 .023 1.74706  .3362 .038 1.77211  .2908 .06 1.6692  .19536 .09098 1.28764
  .09564 .13902 .81295  .03201 .20802 .46518  .0049 .323 .272  .0093 .503 .1582  .06327 .71 .07825  .1655 .862 .04216  .2904 .954 .0203  .43345 .99495 .00875  .5945 .995 .0039  .7621 .952 .0021
  .9163 .87 .00165  1.0263 .757 .0011  1.0622 .631 .0008  1.0026 .503 .00034  .85445 .381 .00019  .6424 .265 .00005  .4479 .175 .00002  .2835 .107 0  .1649 .061 0  .0874 .032 0
  .04677 .017 0  .0227 .00821 0  .011359 .004102 0  .00579 .002091 0  .002899 .001047 0  .00144 .00052 0  .00069 .000249 0  .000332 .00012 0  .000166 .00006 0  .000083 .00003 0  .000042 .000015 0`.trim().split(/\s+/).map(Number);
export const cie = l => { const x = Math.min(Math.max((l - 380) / 10, 0), 40), i = Math.min(Math.floor(x), 39), t = x - i; return [0, 1, 2].map(k => EYE[i * 3 + k] * (1 - t) + EYE[i * 3 + 3 + k] * t); };
const toRGB = ([x, y, z]) => [3.2404542 * x - 1.5371385 * y - 0.4985314 * z, -0.9692660 * x + 1.8760108 * y + 0.0415560 * z, 0.0556434 * x - 0.2040259 * y + 1.0572252 * z];
// Planck's spectral radiance, W / (m^2 sr m)
export const planck = (nm, kelvin) => 1.191042972e-16 / ((nm * 1e-9) ** 5 * (Math.exp(0.01438776877 / (nm * 1e-9 * kelvin)) - 1));
const CMF = LAMBDA.map(cie), STEP = 10e-9;
const see = f => { let x = 0, y = 0, z = 0; for (let i = 0; i < LAMBDA.length; i++) { const v = f(i) * STEP; x += v * CMF[i][0]; y += v * CMF[i][1]; z += v * CMF[i][2]; } return [683 * x, 683 * y, 683 * z]; };
// Out-of-gamut light (a deep orange has less than no blue in sRGB) is brought in toward grey just far enough, at its own luminance
export const inGamut = ([r, g, b]) => { const l = 0.2126 * r + 0.7152 * g + 0.0722 * b, m = Math.min(r, g, b); if (m >= 0 || l <= 0) return [Math.max(r, 0), Math.max(g, 0), Math.max(b, 0)]; const k = l / (l - m); return [r, g, b].map(v => Math.max(l + (v - l) * k, 0)); };   // (rounding can leave the least of them a hair under 0)
export const blackbody = celsius => inGamut(toRGB(see(i => planck(LAMBDA[i], celsius + 273.15))));

// ---------------------------------------------------------------- the glasses (absorption per metre)
// Measured spectra are in glassdata.js, with their sources; cobalt's is for 1 % CoO by weight, a deep studio blue (chosen).
const read = (table, nm) => { const x = Math.min(Math.max((nm - 380) / 10, 0), 40), i = Math.min(Math.floor(x), 39), t = x - i; return table[i] * (1 - t) + table[i + 1] * t; };
const HEATS = Object.keys(COBALT).map(Number).sort((a, b) => a - b), EV = 1239.84198;
// (the measured curve of the one whose edge is at 570 nm, moved in photon energy)
function cadmium(nm50) { const home = EV / 570, edge = EV / nm50; return (nm, c) => { const d = Math.max(c - 20, 0), at = home + (EV / nm - (edge - 4.2e-4 * d)) / (1 + 0.0015 * d); return read(ORANGE[20], EV / Math.max(at, 0.5)) / ORANGE.depth; }; }
export const GLASSES = {
  clear: { doc: 'clear studio glass, 200 ppm iron oxide', absorb: (nm, c) => { const t = Math.min(Math.max((c - 300) / 300, 0), 1); return read(CLEAR.cold, nm) * (1 - t) + read(CLEAR.hot, nm) * t; } },
  cobalt: { doc: 'cobalt blue, 1 % CoO', absorb: (nm, c) => { let i = 0; while (i < HEATS.length - 2 && c > HEATS[i + 1]) i++; const t = Math.min(Math.max((c - HEATS[i]) / (HEATS[i + 1] - HEATS[i]), 0), 1); return read(COBALT[HEATS[i]], nm) * (1 - t) + read(COBALT[HEATS[i + 1]], nm) * t; } },
  // Cadmium glasses: more selenium, a longer edge, from yellow through orange to red. The edge is a semiconductor's: it slides to longer
  // waves and softens as the glass heats, so an orange is blood red at 600 C and nearly black at 900, where it glows like any dark body
  orange: { doc: 'cadmium sulfoselenide orange (SCHOTT OG570, 3 mm at its own strength)', absorb: cadmium(570) },
  tangerine: { doc: 'a redder cadmium orange (as SCHOTT OG590 is made: the same glass with its edge at 590 nm)', absorb: cadmium(590) },
  white: { doc: 'opal white: it scatters, and hardly absorbs', absorb: () => WHITE },
  black: { doc: 'takes in all light, so it glows as brightly as anything can', absorb: () => 1e9 },
};
// how much a flake of copper or of gold in the glass reflects, linear sRGB
const metal = shares => { const c = toRGB(see(i => planck(LAMBDA[i], 5000) * shares[i])), w = toRGB(see(i => planck(LAMBDA[i], 5000))); return c.map((v, k) => v / w[k]); };
export const copper = () => metal(COPPER), gold = () => metal(GOLD);

export const mixture = (glass, other, share) => { const [a, b] = [glass, other].map(named); return { doc: 'two glasses mixed', absorb: (nm, c) => a.absorb(nm, c) * (1 - share) + b.absorb(nm, c) * share }; };
const named = glass => { const g = typeof glass === 'string' ? GLASSES[glass] : glass; if (!g) throw new Error(`no glass called '${glass}': ${Object.keys(GLASSES).join(', ')}`); return g; };
export const spectrum = (glass, celsius = 20) => { const g = named(glass); return LAMBDA.map(l => g.absorb(l, celsius)); };
const whiteLight = LAMBDA.map(l => planck(l, 5000)), whiteRGB = toRGB(see(i => whiteLight[i]));
export function transmitted(glass, metres, celsius = 20) {
  const a = spectrum(glass, celsius), c = toRGB(see(i => whiteLight[i] * Math.exp(-a[i] * metres)));
  return c.map((v, k) => Math.min(Math.max(v / whiteRGB[k], 0), 1));
}
export function glowing(glass, metres, celsius) {
  const a = spectrum(glass, celsius);
  return inGamut(toRGB(see(i => planck(LAMBDA[i], celsius + 273.15) * -Math.expm1(-a[i] * metres))));
}
export const luminance = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

// ---------------------------------------------------------------- heat
// NIST's soda-lime standard (SRM 710a): log10 of the viscosity in Pa s, from its certified Vogel-Fulcher-Tammann fit
export const viscosity = celsius => 10 ** (-2.626 + 4239 / Math.max(celsius - 266, 1));
// The softer soda-lime that studios blow, 4 to 13 times less stiff at the same heat: measured from 527 to 1015 C (Jackson et al. 2022, J. Am. Ceram. Soc. 105,
// Table 2), and beyond that along the curve its last points lie on: 5700 / (T - 430 K))
const STUDIO = [[526.67, 11.64], [541.21, 10.83], [554.55, 10.26], [577.58, 9.42], [616.36, 8.22], [649.09, 7.23], [679.39, 6.48], [716.97, 5.70], [758.18, 4.96], [821.21, 4.15], [881.82, 3.49], [978.79, 2.68], [1015.15, 2.47]];
export const studioViscosity = (() => {
  // straight lines in 1 / (T - 430 K) between the measured points, which is nearly how it runs, eased by a parabola so that it has no corners
  const X = STUDIO.map(([c]) => 1000 / (c + 273.15 - 430)), Y = STUDIO.map(p => p[1]), n = X.length, D = X.slice(1).map((x, i) => (Y[i + 1] - Y[i]) / (x - X[i])), m = X.map((_, i) => (i === 0 ? D[0] : i === n - 1 ? 5.7 : D[i - 1] * D[i] <= 0 ? 0 : 2 * D[i - 1] * D[i] / (D[i - 1] + D[i])));
  return celsius => {
    if (celsius >= STUDIO[n - 1][0]) return 10 ** (Y[n - 1] + 5.7 * (1000 / (celsius + 273.15 - 430) - X[n - 1])); if (celsius <= STUDIO[0][0]) return 10 ** (Y[0] + m[0] * (1000 / Math.max(celsius + 273.15 - 430, 40) - X[0]));
    let i = 0; while (celsius > STUDIO[i + 1][0]) i++; const x = 1000 / (celsius + 273.15 - 430), h = X[i + 1] - X[i], t = (x - X[i]) / h, a = 1 - t;
    return 10 ** (Y[i] * (1 + 2 * t) * a * a + h * m[i] * t * a * a + Y[i + 1] * t * t * (3 - 2 * t) - h * m[i + 1] * t * t * a);
  };
})();

// How well a sheet of clear glass radiates, all wavelengths together: half transparent to 2.8 um, nearly opaque to 5, opaque beyond
// (two-band absorption of soda-lime, Liu et al. 2016, J. Am. Ceram. Soc. 99, 1271; 0.9 at the surface past 5 um)
export const shareBelow = lT => { const v = 14387.77 / lT; let s = 0; for (let n = 1; n < 20; n++) s += Math.exp(-n * v) / n * (v ** 3 + 3 * v * v / n + 6 * v / n ** 2 + 6 / n ** 3); return 15 / Math.PI ** 4 * s; };   // a black body's share below wavelength x temperature (um K)
export function sheetEmissivity(metres, celsius) {
  const T = celsius + 273.15, f1 = shareBelow(2.8 * T), f2 = shareBelow(5 * T), R = 0.0945, slab = a => { const t = Math.exp(-a * metres * 1.8); return (1 - R) * (1 - t) / (1 - R * t); };   // (1.8: a sheet's mean path for light going every way)
  return f1 * slab(30.7) + (f2 - f1) * slab(476) + (1 - f2) * 0.9;
}
export function coolingWall({ thickness, from = 900, emissivity = null, air = 15, room = 25, density = 2500, heat = 1172, ...rest }) {
  refuse('coolingWall', rest);
  const T = [from], dt = 0.25; let t = from;
  while (t > room + 5 && T.length < 40000) { const k = t + 273.15; t -= dt * 2 * ((emissivity ?? sheetEmissivity(thickness, t)) * 5.670374e-8 * (k ** 4 - (room + 273.15) ** 4) + air * (t - room)) / (density * heat * thickness); T.push(t); }
  return s => { const x = Math.max(s, 0) / dt, i = Math.min(Math.floor(x), T.length - 2); return i >= T.length - 2 ? T[T.length - 1] : T[i] + (T[i + 1] - T[i]) * (x - i); };
}

// ---------------------------------------------------------------- for a page's shaders
// Two small float textures: a row per temperature for each glass, thickness along it (on a log scale from 1 um to 0.5 m).
const L0 = Math.log(1e-6), L1 = Math.log(0.5);
export function opticsTables(glasses, { cells = 96, temps = 28, t0 = 20, t1 = 1240, ...rest } = {}) {
  refuse('createGlassOptics', rest);
  const H = glasses.length * temps, pass = new Float32Array(cells * H * 4), glow = new Float32Array(cells * H * 4), heats = Array.from({ length: temps }, (_, j) => t0 + (t1 - t0) * j / (temps - 1)), white = whiteLight, K = LAMBDA.length;
  glasses.forEach((n, g) => { for (let j = 0; j < temps; j++) { const c = heats[j], a = spectrum(n, c), hot = c > 420, body = hot && LAMBDA.map(l => planck(l, c + 273.15)), share = new Float64Array(K); for (let i = 0; i < cells; i++) {
    const l = i === 0 ? 0 : Math.exp(L0 + (L1 - L0) * i / (cells - 1)), at = ((g * temps + j) * cells + i) * 4; for (let k = 0; k < K; k++) share[k] = Math.expm1(-a[k] * l);
    pass.set([...toRGB(see(k => white[k] * (1 + share[k]))).map((v, k) => Math.min(Math.max(v / whiteRGB[k], 0), 1)), 1], at); glow.set([...(hot ? inGamut(toRGB(see(k => body[k] * -share[k]))).map(v => Math.sqrt(v)) : [0, 0, 0]), 1], at);   // (the glow as a square root: it spans six decades)
  } } });
  return { pass, glow, cells, rows: H, temps, t0, t1 };
}
// The same for two glasses and all their mixtures, in n steps from the first to the other, one block of rows after another. (Worked out together: from one step to the next every wavelength loses the same share once more. Sixteen steps take as long as two glasses do by themselves)
export function mixedTables(glass, other, n, { cells = 96, temps = 28, t0 = 20, t1 = 1240, ...rest } = {}) {
  refuse('mixedTables', rest);
  const K = LAMBDA.length, pass = new Float32Array(cells * temps * n * 4), glow = new Float32Array(cells * temps * n * 4), left = new Float64Array(K), by = new Float64Array(K), body = new Float64Array(K);
  // (what each wavelength adds to red, green and blue; and of white light, as a share of white)
  const eye = LAMBDA.map((_, i) => toRGB(see(k => (k === i ? 1 : 0)))), W = eye.map((c, i) => c.map((v, k) => v * whiteLight[i] / whiteRGB[k]));
  for (let j = 0; j < temps; j++) {
    const c = t0 + (t1 - t0) * j / (temps - 1), a = spectrum(glass, c), b = spectrum(other, c), hot = c > 420; if (hot) for (let k = 0; k < K; k++) body[k] = planck(LAMBDA[k], c + 273.15);
    for (let i = 0; i < cells; i++) {
      const l = i === 0 ? 0 : Math.exp(L0 + (L1 - L0) * i / (cells - 1)); for (let k = 0; k < K; k++) { const deep = Math.max(a[k], b[k]) * l > 600; left[k] = deep ? 0 : Math.exp(-a[k] * l); by[k] = deep ? 0 : Math.exp((a[k] - b[k]) * l / (n - 1)); }   // (deep: past what a number holds, and told one by one)
      for (let q = 0; q < n; q++) {
        const at = ((q * temps + j) * cells + i) * 4; let r = 0, g = 0, u = 0, R = 0, G = 0, B = 0;
        for (let k = 0; k < K; k++) { const v = by[k] === 0 ? Math.exp(-(a[k] + (b[k] - a[k]) * q / (n - 1)) * l) : left[k], w = W[k], e = eye[k]; r += w[0] * v; g += w[1] * v; u += w[2] * v; if (hot) { const h = body[k] * (1 - v); R += e[0] * h; G += e[1] * h; B += e[2] * h; } left[k] = v * by[k]; }
        pass[at] = Math.min(Math.max(r, 0), 1); pass[at + 1] = Math.min(Math.max(g, 0), 1); pass[at + 2] = Math.min(Math.max(u, 0), 1); pass[at + 3] = 1;
        if (hot) { const [x, y, z] = inGamut([R, G, B]); glow[at] = Math.sqrt(x); glow[at + 1] = Math.sqrt(y); glow[at + 2] = Math.sqrt(z); } glow[at + 3] = 1;
      }
    }
  }
  return { pass, glow };
}
export function createGlassOptics(THREE, tsl, glasses, options) {
  const all = glasses.map(g => { if (typeof g === 'string' || typeof g?.absorb === 'function') return { name: g, glass: g, steps: 1 }; const { name, glass, mixed = 1, ...rest } = g; refuse('createGlassOptics: a place', rest); if (typeof name !== 'string' || !glass) throw new Error('createGlassOptics: a place needs a name and a glass'); if (!(Number.isInteger(mixed) && mixed >= 1 && mixed <= 64)) throw new Error('createGlassOptics: `mixed` is in how many steps two glasses are mixed there: 2 to 64'); return { name, glass, place: true, steps: mixed, other: null }; });
  if (!all.some(g => g.name === 'black')) all.push({ name: 'black', glass: 'black', steps: 1 });   // (what a hot white or a chip gives out is told from a black body)
  const names = all.map(g => g.name), twice = names.find((n, i) => names.indexOf(n) !== i); if (twice) throw new Error(`createGlassOptics: '${twice}' is there twice`);
  const { texture, vec2, float, clamp, log, max, round } = tsl, t = opticsTables(all.map(g => g.glass), options), halves = d => { const h = new Uint16Array(d.length); for (let i = 0; i < d.length; i++) h[i] = THREE.DataUtils.toHalfFloat(d[i]); return h; };
  // (a place for two glasses has a block of rows for every step: all of them the first one's for now. first: which block a glass begins with)
  const block = t.cells * t.temps * 4, first = []; let blocks = 0; for (const g of all) { first.push(blocks); blocks += g.steps; } if (blocks > all.length) for (const k of ['pass', 'glow']) { const wide = new Float32Array(blocks * block); all.forEach((g, i) => { for (let q = 0; q < g.steps; q++) wide.set(t[k].subarray(i * block, (i + 1) * block), (first[i] + q) * block); }); t[k] = wide; } t.rows = blocks * t.temps;
  const make = d => { const x = new THREE.DataTexture(halves(d), t.cells, t.rows, THREE.RGBAFormat, THREE.HalfFloatType); x.magFilter = x.minFilter = THREE.LinearFilter; x.colorSpace = THREE.NoColorSpace; x.needsUpdate = true; return x; };
  const passTex = make(t.pass), glowTex = make(t.glow);
  const at = (name, metres, celsius, share = null) => {
    const g = names.indexOf(name); if (g < 0) throw new Error(`createGlassOptics: '${name}' is not among its glasses (${names.join(', ')})`); if (share !== null && all[g].steps < 2) throw new Error(`createGlassOptics: '${name}' holds one glass: it has no share of another (\`mixed\`)`);
    const x = clamp(log(max(float(metres), 1e-7)).sub(L0).div(L1 - L0), 0, 1).mul(t.cells - 1).add(0.5).div(t.cells), row = clamp(float(celsius).sub(t.t0).div(t.t1 - t.t0), 0, 1).mul(t.temps - 1).add(first[g] * t.temps + 0.5);
    return vec2(x, (share === null ? row : row.add(round(clamp(float(share), 0, 1).mul(all[g].steps - 1)).mul(t.temps))).div(t.rows));
  };
  return {
    names, tables: [passTex, glowTex], pass: (n, l, c, share) => texture(passTex, at(n, l, c, share)).level(0).rgb, glow: (n, l, c, share) => { const r = texture(glowTex, at(n, l, c, share)).level(0).rgb; return r.mul(r); },
    // whether a share of another glass can be asked for in that place
    mixes: name => (all[names.indexOf(name)]?.steps ?? 1) > 1,
    // another glass into the place of that name (some 8 ms), or two (other: with a place that is `mixed`)
    fill(name, glass, other = null) { const g = names.indexOf(name); if (!all[g]?.place) throw new Error(`createGlassOptics: fill: '${name}' is not a place that was kept for a glass (${all.filter(o => o.place).map(o => o.name).join(', ') || 'none was'})`); if (other && all[g].steps < 2) throw new Error(`createGlassOptics: fill: '${name}' is a place for one glass (\`mixed\`)`); if (all[g].glass === glass && all[g].other === other) return; if (other) named(other); named(glass); Object.assign(all[g], { glass, other });
      const { cells, temps, t0, t1 } = t, n = all[g].steps, o = other ? mixedTables(glass, other, n, { cells, temps, t0, t1 }) : opticsTables([glass], { cells, temps, t0, t1 }); for (const [x, d] of [[passTex, o.pass], [glowTex, o.glow]]) { const h = halves(d); if (other) x.image.data.set(h, first[g] * block); else for (let q = 0; q < n; q++) x.image.data.set(h, (first[g] + q) * block); x.needsUpdate = true; } },
    dispose() { passTex.dispose(); glowTex.dispose(); },
  };
}
