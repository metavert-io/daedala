// Solids that crack, for daedala/solvers/mpm-solid: each material's measured constants, with where they come from, and what
// the solver derives from them. Values marked "chosen" have no single published source: they are picked within the range the
// literature gives, and the comment says why.
//
// Elasticity is fixed-corotated (Stomakhin et al. 2012) from E and nu; wood adds a fibre term along its grain (AnisoMPM,
// Wolper et al. 2020) so that its stiffness along the grain is E_L and across it E_perp.
// Damage follows AnisoMPM's phase field (eq. 6-9): the driving force is Phi = (A s+ : s+ A) / sigma_c^2 with s+ the tensile
// part of the stress and A = I + alpha a(x)a the structural tensor; alpha = 0 for isotropic materials. Wood's matrix uses
// Hashin's (1980) criterion in the grain's frame instead, (s_T / Y_t)^2 + (tau_L / S)^2 (with alpha near -1 the principal
// form is too sensitive to the principal direction), and its fibres a damage of their own against X_t, so the grain is
// X_t / Y_t times as strong along as across. Compressive failure (concrete's cylinder test, wood crushing under the ball) adds a Drucker-Prager branch
// sqrt(J2) / (c + f p) and a fibre-crushing branch. The softening after the peak is linear in the crack band (Bazant & Oh
// 1983, Materials and Structures 16:155-177): the energy one crack takes per area is the material's measured fracture
// energy G_c, over a band one cell wide.
// Plasticity: von Mises on sqrt(J2) with a yield stress tau_y = tau_0 + (rate / A)^(1/n): clay's undrained shear strength
// (tau_0 = s_u), ice's Glen flow law (tau_0 = 0, A, n = 3), which is why ice flows under a slow press and breaks under a ball.

const MPa = 1e6, GPa = 1e9;

// Drucker-Prager matched to Mohr-Coulomb in triaxial compression (the same match as daedala/solvers/mpm's sand), with the
// cohesion set so that uniaxial compression fails at f_c: sqrt(J2) = f_c / sqrt(3), p = f_c / 3.
export function druckerPrager(fc, phiDeg) {
  const s = Math.sin(phiDeg * Math.PI / 180), f = 6 * s / (Math.sqrt(3) * (3 - s));
  return { c: fc / Math.sqrt(3) - f * fc / 3, f };
}

function fibreBand(m, dx) {
  const G = m.Gfibre ?? 10 * m.Gc, Xt = Math.min(m.Xt, Math.sqrt(2 * G * m.EL / dx));
  return { Xt, xfFibre: Math.max(1.02, 2 * G * m.EL / (Xt * Xt * dx)) };
}

// Dynamic increase factors for concrete, f_c in Pa: tension DIF = (rate / 1e-6)^delta up to 1/s, beta (rate / 1e-6)^(1/3)
// above; compression DIF = (rate / 30e-6)^(1.026 alpha) up to 30/s, gamma (rate / 30e-6)^(1/3) above
export function concreteDIF(fc) {
  const r = fc / 10e6, delta = 1 / (1 + 8 * r), alpha = 1 / (5 + 9 * r);
  return { delta, beta: 10 ** (6 * delta - 2), alpha, gamma: 10 ** (6.156 * alpha - 2) };
}
export function difAt(d, rate) {
  const rt = Math.max(rate / 1e-6, 1), rc = Math.max(rate / 30e-6, 1);
  return { tension: rate <= 1 ? rt ** d.delta : d.beta * rt ** (1 / 3), compression: rate <= 30 ? rc ** (1.026 * d.alpha) : d.gamma * rc ** (1 / 3) };
}

export const SOLIDS = {
  concrete: {
    kind: 'brittle', label: 'concrete (C30/37)',
    // EN 1992-1-1:2004 Table 3.1, class C30/37: f_cm 38 MPa, f_ctm 2.9 MPa, E_cm 33 GPa; nu 0.2 (EN 1992-1-1 3.1.3(4));
    // density 2400 kg/m3 (EN 1991-1-1 Table A.1, plain concrete, 24 kN/m3)
    E: 33 * GPa, nu: 0.2, rho: 2400, ft: 2.9 * MPa, fc: 38 * MPa,
    // fib Model Code 2010 eq. 5.1-9: G_F = 73 f_cm^0.18 = 140 N/m
    Gc: 73 * 38 ** 0.18,
    // friction angle chosen 37 deg, the usual Mohr-Coulomb fit of normal concrete's failure envelope (Chen, Plasticity in
    // Reinforced Concrete, 1982, ch. 5, gives 30-40 deg)
    phi: 37,
    // strength scatter: EN 1992-1-1 Table 3.1's 5% and 95% fractiles of f_ct (2.0 and 3.8 MPa about a mean of 2.9) are a
    // coefficient of variation of 0.19, which is a Weibull modulus of about 6.5
    weibull: 6.5, grain: 0.016,   // (strength varies over the aggregate's largest size, 16 mm: chosen, a common mix)
    // compressive strength scatters less: f_ck = f_cm - 8 MPa (EN 1992-1-1 Table 3.1) is a standard deviation of 4.9 MPa,
    // a coefficient of variation of 0.13 against the tensile 0.19. Chosen: no scatter in the crushing strength at all (a
    // huge modulus). With even the compressive scatter, grains that crushed first split the cylinder through the tension
    // they put round them at 0.73 of f_cm; it is the tensile flaws that start concrete's cracks, and those keep theirs.
    weibullC: 1e6,
    // strength rises with the strain rate: Malvar & Ross (1998), ACI Materials Journal 95(6):735-739 (tension) and the
    // CEB-FIP Model Code 1990 (compression), as given by Malvar & Crawford (1998), DoD Explosives Safety Seminar
    rate: 'concrete',
    // (a fresh break paler than the cast face, which weathers: chosen, 1.25 times, from photographs of broken pavers)
    look: { kind: 'concrete', outer: [0.34, 0.33, 0.31], inner: [0.42, 0.41, 0.39], aggregate: [0.20, 0.19, 0.18] },
  },
  ceramic: {
    kind: 'brittle', label: 'porcelain',
    // Cook (2025), The Strength of Bone China and Hard Porcelain, Zenodo 10.5281/zenodo.14879271, Table 1, hard porcelain
    // medians: E 68.5 GPa, peak strength 64.6 MPa. Density 2400 kg/m3 and nu 0.22 chosen (typical whiteware).
    E: 68.5 * GPa, nu: 0.22, rho: 2400, ft: 64.6 * MPa,
    // compressive strength chosen ten times the tensile (brittle ceramics fail in compression at 8-15 times their tensile
    // strength; no tableware source was found)
    fc: 646 * MPa, phi: 30,
    // K_Ic 1.3 MPa m^0.5 (electrical porcelain, Agbarakwe 1984, as cited by Kian 2001, Sheffield thesis ch. 1; no value for
    // tableware was found): G_c = K^2 / E = 24.7 J/m2
    Gc: (1.3 * MPa) ** 2 / (68.5 * GPa),
    // Weibull modulus 6.5: dental feldspathic porcelain 5.7-7.1 (de Almeida Junior et al. 2018, Ceramica 64:491-497)
    weibull: 6.5,
    // (the body under the glaze white, as hard porcelain's is; its glaze 0.3 mm thick, chosen: tableware glazes are fired
    // 0.1-0.5 mm thick)
    look: { kind: 'ceramic', outer: [0.93, 0.93, 0.91], inner: [0.88, 0.87, 0.84], glaze: 1, glazeDepth: 0.0003 },
  },
  ice: {
    kind: 'viscoplastic', label: 'ice (-10 C)',
    // Gammon, Kiefte, Clouter & Denner (1983), J. Glaciol. 29(103):433-460, Table VIII: polycrystalline ice E 9.33 GPa,
    // nu 0.325; density 917 kg/m3
    E: 9.33 * GPa, nu: 0.325, rho: 917,
    // Petrovic (2003), J. Mater. Sci. 38:1-6: tensile 0.7-3.1 MPa, compressive 5-25 MPa, K_Ic 0.05-0.15 MPa m^0.5, Weibull
    // modulus about 5. Middle values taken: 1.5 MPa, 15 MPa, 0.1 MPa m^0.5.
    ft: 1.5 * MPa, fc: 15 * MPa, phi: 30, Gc: (0.1 * MPa) ** 2 / (9.33 * GPa), weibull: 5, grain: 0.005,   // (over its crystals: Petrovic, flaws about a grain's size)
    // Glen's flow law, n = 3, A(-10 C) = 3.5e-25 s^-1 Pa^-3 (Cuffey & Paterson 2010, as tabulated by Luthi, Walter & Werder,
    // Physics of Glaciers notes, ETH 2020, Table B.1): rate = A tau^3, so tau_y = (rate / A)^(1/3)
    tau0: 0, A: 3.5e-25, n: 3,
    look: { kind: 'ice', outer: [0.80, 0.90, 0.97], inner: [0.88, 0.95, 1.0] },
  },
  clay: {
    kind: 'ductile', label: 'clay (firm, wet)',
    // a firm clay: undrained shear strength s_u 50 kPa (BS 5930:1999, firm 40-75 kPa); E_u = 400 s_u (chosen within the
    // 200-1500 range of Duncan & Buchignani 1976, Univ. of California Geotech. Eng. Report); nu 0.45 (undrained clay is near
    // 0.5; 0.45 keeps the time step workable); density 1900 kg/m3 (chosen, saturated clay 1800-2100)
    E: 400 * 50e3, nu: 0.45, rho: 1900, tau0: 50e3, A: 0, n: 1,
    // it tears where it has flowed far: full damage at an equivalent plastic strain of 1.5 (chosen) and a tensile strength of
    // twice s_u (chosen), which its yield keeps it from reaching
    ft: 100e3, epf: 1.5, Gc: 1e4, weibull: 0,
    look: { kind: 'clay', outer: [0.33, 0.20, 0.12], inner: [0.27, 0.16, 0.10], sand: [0.42, 0.33, 0.22] },
  },
  granite: {
    kind: 'brittle', label: 'granite',
    // typical of Westerly granite (chosen within the ranges reviewed by Goodman, Introduction to Rock Mechanics, 1989,
    // Table 3.1, not checked against one source): E 50 GPa, nu 0.25, UCS 200 MPa, tensile 10 MPa, K_Ic 1.5 MPa m^0.5
    E: 50 * GPa, nu: 0.25, rho: 2650, ft: 10 * MPa, fc: 200 * MPa, phi: 45, Gc: (1.5 * MPa) ** 2 / (50 * GPa), weibull: 8, grain: 0.005,
    look: { kind: 'stone', outer: [0.62, 0.60, 0.58], inner: [0.70, 0.66, 0.62], aggregate: [0.20, 0.19, 0.19] },
  },
  oak: {
    kind: 'wood', label: 'white oak',
    // Wood Handbook (FPL-GTR-282, 2021, ch. 5) Table 5-3a, white oak at 12% moisture: specific gravity 0.68, MOE 12.3 GPa,
    // compression parallel 51.3 MPa, perpendicular 7.4 MPa, shear parallel 13.8 MPa, tension perpendicular 5.5 MPa.
    // E_L = MOE + 10% (the table's note: shear deflection) = 13.5 GPa. Table 5-1: E_T/E_L 0.072, E_R/E_L 0.163; the solver is
    // transversely isotropic, E_perp = their mean, 0.118 E_L. Density 0.68 x 1.12 (12% moisture) = 762 kg/m3.
    // Tension parallel: Table 5-7 lists no white oak; pin oak 112.4 MPa green, +32% at 12% (its footnote) = 148 MPa.
    // Mode I fracture toughness TL: northern red oak 0.41 MPa m^0.5 (Table 5-10), G_c = K^2 / E_perp.
    E: 13.5 * GPa * 0.118, EL: 13.5 * GPa, nu: 0.35, rho: 762, ft: 5.5 * MPa, Xt: 148 * MPa, Xc: 51.3 * MPa, Yc: 7.4 * MPa, shear: 13.8 * MPa,
    Gc: (0.41 * MPa) ** 2 / (13.5 * GPa * 0.118), Gfibre: 1e4, weibull: 6, grain: 0.008,   // (Weibull modulus and its scale, 8 mm, chosen)
    // (ring-porous: a band of earlywood vessels about 0.25 mm across each year, and broad rays, drawn about 3 mm apart round
    // the rings: Wood Handbook ch. 2, white oak; the spacing chosen. Its colours, linear, from a photograph of oak (Poly
    // Haven's oak_veneer_01, CC0): light its lightest 70-90 % by luminance, dark its darkest 2-12 %: honey and mid-brown)
    look: { kind: 'wood', light: [0.40, 0.245, 0.12], dark: [0.294, 0.16, 0.065], ring: 0.0022, pores: 0.00025, rays: 0.003 },
  },
  pine: {
    kind: 'wood', label: 'eastern white pine',
    // Table 5-3a, eastern white pine: specific gravity 0.35, MOE 8.5 GPa (E_L 9.35), compression parallel 33.1 MPa,
    // perpendicular 3.0, shear 6.2, tension perpendicular 2.1 MPa. Table 5-1 has no eastern white pine: western white pine's
    // E_T/E_L 0.038, E_R/E_L 0.078 (mean 0.058). Table 5-7: 73.1 MPa green, +13% at 12% = 82.6 MPa. Table 5-10: western white
    // pine TL 0.25 MPa m^0.5. Density 0.35 x 1.12 = 392 kg/m3.
    E: 9.35 * GPa * 0.058, EL: 9.35 * GPa, nu: 0.33, rho: 392, ft: 2.1 * MPa, Xt: 82.6 * MPa, Xc: 33.1 * MPa, Yc: 3.0 * MPa, shear: 6.2 * MPa,
    Gc: (0.25 * MPa) ** 2 / (9.35 * GPa * 0.058), Gfibre: 1e4, weibull: 6, grain: 0.008,
    look: { kind: 'wood', light: [0.80, 0.66, 0.46], dark: [0.66, 0.48, 0.28], ring: 0.004 },
  },
};

export const SOLID_NAMES = Object.keys(SOLIDS);
export const SOLID_ID = Object.fromEntries(SOLID_NAMES.map((k, i) => [k, i + 1]));   // 0: dead

// What the solver needs, for a cell size dx: Lame constants, the damage parameters (the crack band's end ratio x_f from G_c,
// the structural tensor's alpha), the yield. kind: 0 brittle, 1 wood, 2 ductile or viscoplastic.
export function solidParams(name, dx) {
  const m = SOLIDS[name]; if (!m) throw new Error(`mpm-solid: no material ${name} (${SOLID_NAMES.join(', ')})`);
  const E = m.E, nu = m.nu, mu = E / (2 * (1 + nu)), lambda = E * nu / ((1 + nu) * (1 - 2 * nu));
  // the crack band (one cell wide, h = dx): linear softening from the peak to full damage at x_f times the peak strain, so
  // that the band takes G_c per area: x_f = 2 G_c E / (sigma_c^2 h). Where that would be under 1, the band would hold more
  // energy at its peak than the crack takes (snap-back: porcelain in cells of a few mm), and every cell that broke would set
  // the energy over free as a wave that broke its neighbours (the plate turned to dust). Bazant & Oh's rule for cells that
  // large: the strength drops to sqrt(2 G_c E / h), the most a band of that width can hold and still take G_c, and the band
  // fails as abruptly as the grid allows (x_f 1.02). Finer cells give the measured strength back (porcelain: 26 MPa at
  // 5 mm, 37 at 2.5 mm, 58 at 1 mm, 64.6 below 0.8 mm).
  const sc = Math.min(m.ft, Math.sqrt(2 * m.Gc * E / dx));
  const xf = Math.max(1.02, 2 * m.Gc * E / (sc * sc * dx));
  const dp = m.fc ? druckerPrager(m.fc, m.phi ?? 30) : { c: 0, f: 0 };
  const wood = m.kind === 'wood';
  return {
    name, kind: wood ? 1 : (m.kind === 'ductile' || m.kind === 'viscoplastic') ? 2 : 0,
    mu, lambda, rho: m.rho, sc, xf, alpha: wood ? m.ft / m.Xt - 1 : 0,
    // the fibre term adds 2 kf to the stiffness along the grain
    kf: wood ? (m.EL - E) / 2 : 0,
    // the fibres: strength X_t along the grain, and the work of breaking them across it, G_fibre (with fibres pulling out
    // of the matrix as they go: about 10^4 J/m2 for woods, Gordon, The New Science of Strong Materials, 1976, ch. 5, and
    // Ashby, Easterling, Harrysson & Maiti 1985, Proc. R. Soc. A 398:261-280, toughness across the grain one to two orders
    // above that along it), with the same rule for cells too coarse
    ...(wood ? fibreBand(m, dx) : {}),
    // (wood crushed across its grain does not break: its cells collapse and it carries on at about the proportional-limit
    // stress the Wood Handbook tabulates; that is plastic, not fracture, so it is not a damage branch here, and crushing
    // under a narrow load no longer cut a beam in two at a third of its modulus of rupture)
    dpC: wood ? 0 : dp.c, dpF: wood ? 0 : dp.f, Xc: m.Xc ?? 0, Yc: wood ? m.shear : 0,   // (wood: the slot holds its shear strength parallel to the grain, for Hashin's matrix criterion)
    tau0: m.tau0 ?? 1e30, A: m.A ?? 0, n: m.n ?? 1, epf: m.epf ?? 0, weibull: m.weibull ?? 0,
    dif: m.rate === 'concrete' ? concreteDIF(m.fc) : null,
    scatterC: m.weibullC && m.weibull ? m.weibull / m.weibullC : 0,
    wave: Math.sqrt((lambda + 2 * mu + (wood ? m.EL - E : 0)) / m.rho),
  };
}
