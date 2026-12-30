// Laminated glass: two plies of annealed glass bonded to a PVB interlayer. Both plies crack in a spiderweb (each ply's own
// network from glass-cracks.js: the cone, radial and concentric cracks), but the fragments stay stuck to the interlayer, which
// stretches as a sheet: the pane sags and bulges round the ball and holds it, or tears and lets it through, as its energy
// decides.
//
// The interlayer is Daedala's cloth (cloth.js), pinned along the frame's edges, carrying the glass's mass (both plies'
// fragments bonded to it: 2 x 3 mm x 2,500 kg/m^3 + 0.76 mm x 1,070 kg/m^3 of PVB). Its stiffness is this file's own
// membrane, applied through the cloth's contact hook each substep: every edge a spring of PVB's secant modulus to failure at
// impact rates, sigma_f / eps_f = 28.3 MPa / 1.6 (uncured PVB at 45 s^-1, drop-weight tensile tests: Elkilani et al.,
// Polymers 16, 730, 2024), with a dashpot beside it that works as the sheet unloads, its coefficient eta k / omega from
// PVB's loss factor at the impact's frequency (Trosifol's Prony series, Hana et al., Materials 12, 2241, 2019: eta 1.5 at
// 12 Hz), solved as a damped XPBD constraint (Macklin, Mueller and Chentanez 2016). The sheet tears at PVB's failure
// strain: with a cloth that tears (its tearing release), where it is strained past it; else a ring a little wider than
// the ball is cut round the impact and stitched rigidly, and once the PVB inside it passes its failure strain the ring
// parts and the disc goes on with the ball. Either way the model's penetration energy is checked against Kida et al.'s
// measurement (a 2.26 kg ball on a 300 mm square). The ball is a rigid sphere pressing on the sheet's points through the
// same hook, and takes back every push it gives (momentum conserved). The cracked plies' remaining bending stiffness
// (fragments bearing on each other in compression) is a chosen bending compliance.
//
// createLaminate({ width, height, plies: [3e-3, 3e-3], pvb: { thickness, density, strength, strain }, frame, impact: [u, v],
//   ball: { p, v, mass, radius }, spacing, cut, seed, damping, fractures (the plies' networks, worked out beforehand from
//   laminatePly(o, k)), frequency (Hz: the impact's, for PVB's loss factor; 12), loss (its loss factor, else from the
//   Prony series), concentration (the strain at break's divisor), nativeTear (use the cloth's own tearing; detected),
//   slowStep (s: the substep once the ball has gone through or stopped, 2.5e-4) })
// createLaminateJob(o): the same, resumable (yields between slices of the build).
// PVB_PRONY, pvbLossFactor(f), restitutionFromLoss(eta): PVB's measured viscoelasticity and what it implies for a rebound.
//   -> { step(dt), time, cloth, ball: { p, v, vOut (as it leaves the sheet, held), vThrough }, through, held, torn, native,
//        stitches, broken, plies: [fracture, fracture], pieces: [{ front, back, ply, tri, bary, z }], pose(i, p, q), sag(),
//        maxStrain(), contactTime, eta, freq, tearStrain, events }
import { createCloth } from './cloth.js';
import { annealedFracture, polyCentroid, SODA_LIME } from './glass-cracks.js';
import { fromBasis, qmul } from './glass-shards.js';

export const PVB = { thickness: 0.76e-3, density: 1070, strength: 28.3e6, strain: 1.6 };   // Elkilani et al. 2024 (45 s^-1)

// PVB's viscoelasticity: Trosifol BG R20's shear relaxation as a Prony series at 20 C, from dynamic torsion tests shifted to
// a master curve (Hana, Janda, Schmidt, Zemanova, Sejnoha, Eliasova and Vokac, Materials 12, 2241, 2019, Table 1):
// G(t) = G_inf + sum G_p exp(-t / tau_p); [tau_p (s), G_p (Pa)]
export const PVB_PRONY = { Ginf: 232.26e3, terms: [[1e-5, 1782124.2e3], [1e-4, 519208.7e3], [1e-3, 546176.8e3], [1e-2, 216893.2e3], [1e-1, 13618.3e3], [1, 4988.3e3], [10, 1663.8e3], [1e2, 587.2e3], [1e3, 258.0e3], [1e4, 63.8e3], [1e5, 168.4e3]] };
// its loss factor tan(delta) = G'' / G' at a frequency (Hz): 0.90 at 50 Hz, 0.64 at 200 Hz
export function pvbLossFactor(f, prony = PVB_PRONY) {
  const w = 2 * Math.PI * f; let G1 = prony.Ginf, G2 = 0;
  for (const [tau, G] of prony.terms) { const x = w * tau; G1 += G * x * x / (1 + x * x); G2 += G * x / (1 + x * x); }
  return G2 / G1;
}
// the coefficient of restitution a ball would have off a linear spring that loses that share per cycle (a Kelvin-Voigt
// spring at its own frequency: damping ratio zeta = eta / 2, e = exp(-pi zeta / (1 - zeta^2)^1/2))
export function restitutionFromLoss(eta) { const z = Math.min(eta / 2, 0.99); return Math.exp(-Math.PI * z / Math.sqrt(1 - z * z)); }

// one ply's network options (o: createLaminate's options with the speed normal to the pane): a page can work the two out
// over frames with annealedFractureJob(laminatePly(o, k)) and hand them to createLaminate as `fractures`
export function laminatePly(o, k) {
  const plies = o.plies ?? [3e-3, 3e-3], R = o.ball.radius;
  // (a laminate's plies go on cracking as the sheet bends them: rings every 22 % further out, in every sector, the
  // spiderweb of a struck windscreen; chosen to match its look, the radial count is still the law's)
  return { width: o.width, height: o.height, thickness: plies[k], impact: o.impact ?? [0, 0], speed: o.speed, ball: { radius: R }, seed: (o.seed ?? 1) + k * 17, tEnd: 0.006, ringRatio: 1.22, rings: 20, ringChance: 1, ringFade: 0.98, ringMinGap: 0.003 };
}

// whether Daedala's cloth here can tear (its tearing release): a three-point sheet asked to
function clothTears() {
  try { return typeof createCloth({ P: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0), tris: Int32Array.of(0, 1, 2), tear: { strain: 1, stiffness: 1 } }).tearStrain === 'function'; } catch { return false; }
}

export function createLaminate(o) { const it = createLaminateJob(o); let r = it.next(); while (!r.done) r = it.next(); return r.value; }

// the same as a resumable job (a page builds it while the ball flies in): next() does a slice and yields; its value is the
// laminate
export function* createLaminateJob(o) {
  const F = o.frame, W = o.width, H = o.height, plies = o.plies ?? [3e-3, 3e-3], pvb = { ...PVB, ...o.pvb };
  const hTot = plies[0] + plies[1] + pvb.thickness, g = 9.81, R = o.ball.radius, mb = o.ball.mass;
  const [iu, iv] = o.impact ?? [0, 0], dxs = o.spacing ?? 0.01, cut = o.cut ?? R * 1.2;
  const rhoA = (plies[0] + plies[1]) * SODA_LIME.rho + pvb.thickness * pvb.density;
  const Et = pvb.strength / pvb.strain * pvb.thickness;         // N/m: the sheet's secant stiffness
  const nx = Math.round(W / dxs) + 1, ny = Math.round(H / dxs) + 1;
  const W3 = (u, v, z = 0) => [F.origin[0] + F.U[0] * u + F.V[0] * v + F.N[0] * z, F.origin[1] + F.U[1] * u + F.V[1] * v + F.N[1] * z, F.origin[2] + F.U[2] * u + F.V[2] * v + F.N[2] * z];
  // a cloth that tears (o.tear; Daedala's cloth from its tearing release): the sheet tears where it is strained past PVB's
  // failure strain, wherever that is; else a ring is cut round the impact and stitched, and the PVB under the ball tears it
  const native = o.nativeTear ?? clothTears();
  // the sheet's points on a grid; the ones inside the cut ring belong to the disc
  const UV = [], inner = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const u = -W / 2 + i * W / (nx - 1), v = -H / 2 + j * H / (ny - 1); UV.push(u, v); inner.push(!native && Math.hypot(u - iu, v - iv) < cut ? 1 : 0); }
  const tris = [], copy = new Map(), stitches = [];
  const copyOf = i => { let c = copy.get(i); if (c === undefined) { c = UV.length / 2; UV.push(UV[i * 2], UV[i * 2 + 1]); inner.push(0); copy.set(i, c); stitches.push({ a: i, b: c, alive: true }); } return c; };
  for (let j = 0; j + 1 < ny; j++) for (let i = 0; i + 1 < nx; i++) {
    const a = j * nx + i, b = a + 1, c = a + nx + 1, d = a + nx;
    for (const t of [[a, b, c], [a, c, d]]) {
      const ins = t.map(k => inner[k]);
      if (ins.every(x => x) || ins.every(x => !x)) tris.push(...t);
      else tris.push(...t.map(k => (inner[k] ? copyOf(k) : k)));   // a mixed triangle is the outer sheet's: the cut runs round it
    }
  }
  yield;
  const n = UV.length / 2, P = new Float32Array(n * 3), pinned = new Uint8Array(n);
  // the sheet's edges at each stitched point (its strain is what parts a stitch)
  const near = new Map();
  for (const st of stitches) { near.set(st.a, []); near.set(st.b, []); }
  for (let t = 0; t < tris.length; t += 3) for (let k = 0; k < 3; k++) { const a = tris[t + k], b = tris[t + (k + 1) % 3]; if (near.has(a)) near.get(a).push(b); if (near.has(b)) near.get(b).push(a); }
  const restLen = (a, b) => Math.hypot(UV[a * 2] - UV[b * 2], UV[a * 2 + 1] - UV[b * 2 + 1]);
  // the disc's own edges: the PVB under the ball, where it stretches most
  const discEdges = [];
  for (let t = 0; t < tris.length; t += 3) for (let k = 0; k < 3; k++) { const a = tris[t + k], b = tris[t + (k + 1) % 3]; if (a < b && inner[a] && inner[b]) discEdges.push(a, b, restLen(a, b)); }
  let torn = false;
  for (let k = 0; k < n; k++) { const p = W3(UV[k * 2], UV[k * 2 + 1]); P.set(p, k * 3); const u = UV[k * 2], v = UV[k * 2 + 1]; if (Math.abs(Math.abs(u) - W / 2) < 1e-6 || Math.abs(Math.abs(v) - H / 2) < 1e-6) pinned[k] = 1; }
  const ball = { p: o.ball.p.slice(), v: o.ball.v.slice() };
  let through = false, held = false, broken = 0, contactNow = 0, time = 0, events = [], everTouched = false, contactStart = -1, contactEnd = -1, fastNow = true;
  // after the strike the sheet only settles: its substep then (s; a page may take larger ones to keep up)
  const slowStep = o.slowStep ?? 2.5e-4;
  let settled = false, quiet = 0;
  const impulse = [0, 0, 0];
  const alphaS = 0;                  // a stitch joins rigidly (a springy one stores the strike's energy and gives it back)
  // PVB's damping during the impact: a Kelvin-Voigt dashpot on every edge, c = eta k / omega, with PVB's loss factor at
  // the impact's frequency (about 1 / (2 x the contact time): a held ball presses on the sheet for some 40 ms, so 12 Hz)
  const freq = o.frequency ?? 12, eta = o.loss ?? pvbLossFactor(freq), cEdge = eta * Et / (2 * Math.PI * freq);
  // the membrane's edges from the sheet's triangles (again whenever a tearing cloth has parted some: its triangles then point
  // at copies, and the edges either side of a tear are no longer one), each at its rest length
  let mE = new Int32Array(0), mR = new Float64Array(0), tornVersion = -1, cloth = null;
  const restOf = i => { const r = cloth?.root ? cloth.root[i] : i; return r; };
  function rebuildEdges() {
    const T = cloth?.tris ?? tris, seen = new Set(), E = [], Rl = [];
    for (let t = 0; t < T.length; t += 3) for (let k = 0; k < 3; k++) {
      const a = T[t + k], b = T[t + (k + 1) % 3], key = a < b ? a * 1e7 + b : b * 1e7 + a;
      if (seen.has(key)) continue; seen.add(key);
      const ra = restOf(a), rb = restOf(b);
      E.push(a, b); Rl.push(Math.hypot(UV[ra * 2] - UV[rb * 2], UV[ra * 2 + 1] - UV[rb * 2 + 1]));
    }
    mE = Int32Array.from(E); mR = Float64Array.from(Rl); tornVersion = cloth?.version ?? 0;
  }
  // where PVB tears: at its measured failure strain. With the ring, measured along the sheet's edges, that alone gives the
  // penetration energy Kida et al. measured (2.26 kg ball, 300 mm square: 99-105 J here; 90-144 J measured for 0.5-1.0 mm
  // PVB, about 113 J for 0.76 mm; Materials System 9, 83, 1990). A tearing cloth judges the stretch across each edge from
  // its triangle's deformation, a different measure, and there the strain at break is taken 1.7 times lower (chosen,
  // calibrated to Kida's: 117-124 J), as PVB bridging a glass crack strains over a short delaminated length (through-cracked
  // tensile tests: Butchart and Overend 2012)
  const concentration = o.concentration ?? (native ? 1.7 : 1), tearStrain = pvb.strain / concentration;
  cloth = createCloth({
    // (its own edges all but slack: the membrane is this file's; its bending, damping and drag the cloth's own defaults,
    // with which the penetration energy was checked against Kida et al.)
    P, tris: Int32Array.from(tris), density: rhoA, pinned, stretch: 1e3, bend: o.bend ?? 1e-3, damping: o.damping ?? 0.5, drag: o.drag ?? 0.6, gravity: g,
    thickness: hTot / 2, friction: 0.5, ground: () => 0, tethers: false,
    // (its own springs all but slack here too: it decides where the sheet parts, by the strain, and this file's membrane
    // carries PVB's stiffness and damping)
    ...(native ? { tear: { stiffness: 1, strain: tearStrain, energy: 0, capacity: n * 3 + 64 } } : {}),
    contact: (P2, prev, h, mass, pin) => {
      // the ball moves on through this substep
      for (let k = 0; k < 3; k++) ball.p[k] += ball.v[k] * h; ball.v[1] -= g * h;
      // the PVB membrane: every edge a spring of PVB's secant stiffness with a dashpot beside it, solved as a damped XPBD
      // constraint (Macklin, Mueller and Chentanez 2016): dl = (-C - gamma dx.n) / ((1 + gamma) W + alpha / h^2), gamma =
      // alpha c / h; the dashpot works as the sheet unloads (chosen: a viscoelastic solid's hysteresis, its loss sized by
      // PVB's measured loss factor), so the sheet gives back less than it took, as PVB does
      if (tornVersion !== (cloth?.version ?? 0)) rebuildEdges();
      const at = 1 / (Et * h * h), gamma = cEdge / (Et * h);
      for (let e = 0; e < mE.length; e += 2) {
        const a = mE[e], b = mE[e + 1], wa = pin[a] ? 0 : 1 / mass(a), wb = pin[b] ? 0 : 1 / mass(b), W2 = wa + wb;
        if (W2 === 0) continue;
        const dx = P2[a * 3] - P2[b * 3], dy = P2[a * 3 + 1] - P2[b * 3 + 1], dz = P2[a * 3 + 2] - P2[b * 3 + 2], l = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (l < 1e-12) continue;
        const nx = dx / l, ny = dy / l, nz = dz / l, C = l - mR[e >> 1];
        const dv = ((P2[a * 3] - prev[a * 3]) - (P2[b * 3] - prev[b * 3])) * nx + ((P2[a * 3 + 1] - prev[a * 3 + 1]) - (P2[b * 3 + 1] - prev[b * 3 + 1])) * ny + ((P2[a * 3 + 2] - prev[a * 3 + 2]) - (P2[b * 3 + 2] - prev[b * 3 + 2])) * nz;
        // (the dashpot works while the edge shortens: the sheet gives back less than it took, the hysteresis of a viscoelastic
        // solid, without stiffening it against the strike itself)
        const gm = dv < 0 ? gamma : 0, dl = (-C - gm * dv) / ((1 + gm) * W2 + at);
        P2[a * 3] += wa * dl * nx; P2[a * 3 + 1] += wa * dl * ny; P2[a * 3 + 2] += wa * dl * nz;
        P2[b * 3] -= wb * dl * nx; P2[b * 3 + 1] -= wb * dl * ny; P2[b * 3 + 2] -= wb * dl * nz;
      }
      // the PVB under the ball tears once any of it has stretched past its failure strain: the ring parts and the disc
      // goes with the ball
      if (native && !torn && cloth.cuts > 0) { torn = true; events.push({ t: time, kind: 'tear', p: ball.p.slice(), speed: Math.hypot(...ball.v), energy: 0, mass: 0, size: 2 * R, material: 'PVB' }); }
      // (judged while the ball loads the sheet: afterwards the hanging sheet carries a tenth of a megapascal against PVB's 28,
      // and its strain then is only its larger steps' softness)
      if (!torn && !native && fastNow) for (let e = 0; e < discEdges.length; e += 3) {
        const a = discEdges[e], b = discEdges[e + 1], ex = P2[a * 3] - P2[b * 3], ey = P2[a * 3 + 1] - P2[b * 3 + 1], ez = P2[a * 3 + 2] - P2[b * 3 + 2], l = Math.sqrt(ex * ex + ey * ey + ez * ez);
        if (l / discEdges[e + 2] - 1 > tearStrain) {
          torn = true;
          for (const st of stitches) if (st.alive) { st.alive = false; broken++; }
          events.push({ t: time, kind: 'tear', p: [P2[a * 3], P2[a * 3 + 1], P2[a * 3 + 2]], speed: Math.hypot(...ball.v), energy: 0, mass: 0, size: cut * 2, material: 'PVB' });
          break;
        }
      }
      // the stitches round the cut
      for (const s of stitches) {
        if (!s.alive) continue;
        if (!fastNow) { const a = s.a, b = s.b, dx = P2[b * 3] - P2[a * 3], dy = P2[b * 3 + 1] - P2[a * 3 + 1], dz = P2[b * 3 + 2] - P2[a * 3 + 2], l = Math.sqrt(dx * dx + dy * dy + dz * dz); if (l > 1e-12) { const wa = pin[a] ? 0 : 1 / mass(a), wb = pin[b] ? 0 : 1 / mass(b), lam = l / (wa + wb); P2[a * 3] += wa * lam * dx / l; P2[a * 3 + 1] += wa * lam * dy / l; P2[a * 3 + 2] += wa * lam * dz / l; P2[b * 3] -= wb * lam * dx / l; P2[b * 3 + 1] -= wb * lam * dy / l; P2[b * 3 + 2] -= wb * lam * dz / l; } continue; }
        const a = s.a, b = s.b, dx = P2[b * 3] - P2[a * 3], dy = P2[b * 3 + 1] - P2[a * 3 + 1], dz = P2[b * 3 + 2] - P2[a * 3 + 2], l = Math.hypot(dx, dy, dz);
        // the PVB's strain at the stitch: its own opening over the spacing, or the most any sheet edge at it has stretched
        let eps = l / dxs;
        for (const e of [a, b]) for (const k of near.get(e)) { const r0 = restLen(e, k); if (r0 > 0) eps = Math.max(eps, Math.hypot(P2[e * 3] - P2[k * 3], P2[e * 3 + 1] - P2[k * 3 + 1], P2[e * 3 + 2] - P2[k * 3 + 2]) / r0 - 1); }
        if (eps > tearStrain) { s.alive = false; broken++; events.push({ t: time, kind: 'tear', p: [P2[a * 3], P2[a * 3 + 1], P2[a * 3 + 2]], speed: 0, energy: 0, mass: 0, size: dxs, material: 'PVB' }); continue; }
        if (l < 1e-12) continue;
        const wa = pin[a] ? 0 : 1 / mass(a), wb = pin[b] ? 0 : 1 / mass(b), lam = l / (wa + wb + alphaS / (h * h));
        P2[a * 3] += wa * lam * dx / l; P2[a * 3 + 1] += wa * lam * dy / l; P2[a * 3 + 2] += wa * lam * dz / l;
        P2[b * 3] -= wb * lam * dx / l; P2[b * 3 + 1] -= wb * lam * dy / l; P2[b * 3 + 2] -= wb * lam * dz / l;
      }
      // the ball against the sheet: points inside it pushed to its surface; it takes the push back
      const rr = R + hTot / 2, r2 = rr * rr; let touching = 0;
      const bx = ball.p[0], by = ball.p[1], bz = ball.p[2];
      const nNow = cloth.n ?? n;
      for (let i = 0; i < nNow; i++) {
        const dx = P2[i * 3] - bx; if (dx > rr || dx < -rr) continue;
        const dy = P2[i * 3 + 1] - by; if (dy > rr || dy < -rr) continue;
        const dz = P2[i * 3 + 2] - bz, d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= r2 || pin[i] || (torn && inner[i] === 1)) continue;
        const d = Math.sqrt(d2) || 1e-9, s = (rr - d) / d, m = mass(i);
        P2[i * 3] += dx * s; P2[i * 3 + 1] += dy * s; P2[i * 3 + 2] += dz * s;
        const J = [dx * s * m / h, dy * s * m / h, dz * s * m / h];
        for (let k = 0; k < 3; k++) { ball.v[k] -= J[k] / mb; impulse[k] += J[k]; }
        touching++;
      }
      // once the strike is over the sheet's ringing dies away (the fragments rubbing on each other, PVB's loss: a viscous
      // settle on the points' velocity, chosen time constant 8 ms; the disc that went with the ball is left to fly)
      if (!fastNow) { const k = Math.exp(-h / 0.008), nNow2 = cloth.n ?? n; for (let i = 0; i < nNow2; i++) if (!pin[i] && !(torn && inner[i] === 1)) for (let q = 0; q < 3; q++) prev[i * 3 + q] = P2[i * 3 + q] - (P2[i * 3 + q] - prev[i * 3 + q]) * k; }
      if (!touching && contactNow > 0 && held && !ball.vOut) ball.vOut = ball.v.slice();   // (the ball as it leaves the sheet)
      if (!touching && contactNow > 0 && (held || torn) && !ball.left) ball.left = { t: time, p: ball.p.slice(), v: ball.v.slice() };
      contactNow = touching; if (touching) everTouched = true;
      if (touching && contactStart < 0) contactStart = time; if (touching) contactEnd = time;
    },
  });
  rebuildEdges();
  yield;
  // the plies' fractures (each ply its own network: the struck ply and the back one), their pieces stuck to the sheet
  const speed = Math.max(Math.abs(o.ball.v[0] * F.N[0] + o.ball.v[1] * F.N[1] + o.ball.v[2] * F.N[2]), 0.5);
  // (a laminate's plies go on cracking as the sheet bends them: rings every 25 % further out, in every sector, the
  // spiderweb of a struck windscreen; chosen to match its look, the radial count is still the law's)
  const fr = o.fractures ?? plies.map((h, k) => annealedFracture(laminatePly({ ...o, speed }, k)));
  const zOf = k => (k === 0 ? -1 : 1) * (pvb.thickness / 2 + plies[k] / 2);
  const triOf = (u, v) => {
    const i = Math.min(Math.max(Math.floor((u + W / 2) / (W / (nx - 1))), 0), nx - 2), j = Math.min(Math.max(Math.floor((v + H / 2) / (H / (ny - 1))), 0), ny - 2);
    // the two triangles of that cell, as they ended up in the sheet (copies for the outer side of the cut)
    const cellBase = (j * (nx - 1) + i) * 2;
    for (const t of [cellBase, cellBase + 1]) {
      const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
      const ax = UV[a * 2], ay = UV[a * 2 + 1], bx = UV[b * 2], by = UV[b * 2 + 1], cx = UV[c * 2], cy = UV[c * 2 + 1];
      const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy), l1 = ((by - cy) * (u - cx) + (cx - bx) * (v - cy)) / d, l2 = ((cy - ay) * (u - cx) + (ax - cx) * (v - cy)) / d, l3 = 1 - l1 - l2;
      if (l1 >= -1e-6 && l2 >= -1e-6 && l3 >= -1e-6) return { t, bary: [l1, l2, l3] };
    }
    return { t: cellBase, bary: [1 / 3, 1 / 3, 1 / 3] };
  };
  const pieces = [];
  for (let k = 0; k < fr.length; k++) {
    const f = fr[k];
    let count = 0;
    for (const s of [...f.plug, ...f.shards]) {
      if (++count % 60 === 0) yield;
      const mean = s.front.map((x, q) => (x + s.back[q]) / 2), c = polyCentroid(mean);
      // three anchors spread over the piece (its centroid, the corner furthest from it, the corner furthest off that line):
      // the piece follows the sheet's mean turn across its own extent, so a long shard lies along a bending sheet
      let a1 = 0, d1 = -1; for (let q = 0; q < mean.length; q += 2) { const d = Math.hypot(mean[q] - c[0], mean[q + 1] - c[1]); if (d > d1) { d1 = d; a1 = q; } }
      const ex = (mean[a1] - c[0]) / (d1 || 1), ey = (mean[a1 + 1] - c[1]) / (d1 || 1);
      let a2 = 0, d2 = -1; for (let q = 0; q < mean.length; q += 2) { const d = Math.abs((mean[q] - c[0]) * ey - (mean[q + 1] - c[1]) * ex); if (d > d2) { d2 = d; a2 = q; } }
      const pull = (x, y) => [c[0] + (x - c[0]) * 0.8, c[1] + (y - c[1]) * 0.8];   // (just inside the outline)
      let A = [c, pull(mean[a1], mean[a1 + 1]), d2 > 1e-4 ? pull(mean[a2], mean[a2 + 1]) : [c[0] - ey * 0.005, c[1] + ex * 0.005]].map(([u, v]) => ({ uv: [u, v], ...triOf(u, v) }));
      // (all on the same side of the cut as its centre, or the piece would turn toward the disc as it flies off: else three
      // points close round its centre)
      const side = an => inner[tris[an.t * 3]];
      if (A.some(an => side(an) !== side(A[0]))) A = [c, [c[0] + 0.003, c[1]], [c[0], c[1] + 0.003]].map(([u, v]) => ({ uv: [u, v], ...triOf(u, v) }));
      pieces.push({ front: s.front.map((x, q) => x - c[q & 1]), back: s.back.map((x, q) => x - c[q & 1]), times: s.times, c, ply: k, z: zOf(k), anchors: A, tri: A[0].t, bary: A[0].bary, h: plies[k] });
    }
  }
  // each triangle's frame (to turn a piece with the sheet)
  const frameOf = (t, PP) => {
    const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
    const e1 = [PP[b * 3] - PP[a * 3], PP[b * 3 + 1] - PP[a * 3 + 1], PP[b * 3 + 2] - PP[a * 3 + 2]], e2 = [PP[c * 3] - PP[a * 3], PP[c * 3 + 1] - PP[a * 3 + 1], PP[c * 3 + 2] - PP[a * 3 + 2]];
    let nn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]; const ln = Math.hypot(...nn) || 1; nn = nn.map(x => x / ln);
    if (nn[0] * F.N[0] + nn[1] * F.N[1] + nn[2] * F.N[2] < 0) nn = nn.map(x => -x);   // (the way the pane's N points)
    const l1 = Math.hypot(...e1) || 1, x = e1.map(q => q / l1), y = [nn[1] * x[2] - nn[2] * x[1], nn[2] * x[0] - nn[0] * x[2], nn[0] * x[1] - nn[1] * x[0]];
    return { a, b, c, n: nn, q: fromBasis(x, y, nn) };
  };
  // a piece's anchors where the sheet has them now -> its centre, normal and turn
  const at3 = (an, PP) => { const T = cloth.tris ?? tris, a = T[an.t * 3], b = T[an.t * 3 + 1], c = T[an.t * 3 + 2], [l1, l2, l3] = an.bary; return [0, 1, 2].map(k => PP[a * 3 + k] * l1 + PP[b * 3 + k] * l2 + PP[c * 3 + k] * l3); };
  const frameOfPiece = (pc, PP) => {
    const [p0, p1, p2] = pc.anchors.map(an => at3(an, PP));
    const x0 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]], lx = Math.hypot(...x0) || 1, x = x0.map(q => q / lx), e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
    let nn = [x[1] * e2[2] - x[2] * e2[1], x[2] * e2[0] - x[0] * e2[2], x[0] * e2[1] - x[1] * e2[0]]; const ln = Math.hypot(...nn) || 1; nn = nn.map(q => q / ln);
    if (nn[0] * F.N[0] + nn[1] * F.N[1] + nn[2] * F.N[2] < 0) nn = nn.map(q => -q);
    const y = [nn[1] * x[2] - nn[2] * x[1], nn[2] * x[0] - nn[0] * x[2], nn[0] * x[1] - nn[1] * x[0]];
    return { p: p0, n: nn, q: fromBasis(x, y, nn) };
  };
  yield;
  for (const pc of pieces) { const fm = frameOfPiece(pc, P); pc.rest = [-fm.q[0], -fm.q[1], -fm.q[2], fm.q[3]]; }
  const q0 = fromBasis(F.U, F.V, F.N);
  const tEndCracks = Math.max(...fr.map(f => f.stats.tLast));

  // is the ball within two of the larger steps' travel of the sheet, or nearer?
  function ballNear() {
    const reach = R + hTot / 2 + Math.hypot(...ball.v) * 2 * Math.max(2e-3, slowStep), r2 = reach * reach, PP = cloth.P, nn = cloth.n ?? n;
    for (let i = 0; i < nn; i++) {
      if (torn && inner[i] === 1) continue;
      const dx = PP[i * 3] - ball.p[0], dy = PP[i * 3 + 1] - ball.p[1], dz = PP[i * 3 + 2] - ball.p[2];
      if (dx * dx + dy * dy + dz * dz < r2) return true;
    }
    return false;
  }
  function step(dt) {
    events = [];
    let left = dt;
    while (left > 1e-12) {
      // small substeps while the ball is on the sheet, larger once it has gone through or come to rest
      // (small ones as long as the ball touches the sheet, held or not: a rebound needs them as much as the strike)
      // (fast: 20 microseconds, the step the penetration energy was checked at: the membrane's single XPBD pass is softer
      // at larger steps)
      // (a ball that comes to a sheet at rest, or later than it took the sheet to come to rest, wakes it and is met with the
      // small substeps too)
      const due = (settled || (!everTouched && time >= 0.05)) && ballNear();
      if (due && settled) { settled = false; quiet = 0; }
      const fast = contactNow > 0 || (!through && !held && (time < 0.05 || (due && !everTouched))), h = fast ? 2e-5 : slowStep;
      fastNow = fast;
      const d = Math.min(left, fast ? 2e-4 : Math.max(2e-3, slowStep)), sub = Math.max(1, Math.round(d / h));
      // (once the sheet has come to rest, every point slower than 5 cm/s for 50 ms, it is left as it lies; the ball flies on)
      if (settled) { for (let k = 0; k < 3; k++) ball.p[k] += ball.v[k] * d; ball.p[1] -= g * d * d / 2; ball.v[1] -= g * d; }
      else {
        cloth.step(d, sub);
        if (!fast) { let vmax = 0; const V = cloth.V, nn = cloth.n ?? n; for (let i = 0; i < nn; i++) { if (pinned[i] || (torn && inner[i] === 1)) continue; const v2 = V[i * 3] ** 2 + V[i * 3 + 1] ** 2 + V[i * 3 + 2] ** 2; if (v2 > vmax) vmax = v2; } quiet = Math.sqrt(vmax) < 0.05 ? quiet + d : 0; if (quiet > 0.05) settled = true; }
      }
      time += d; left -= d;
      // through: most of the ring has parted and the ball is past the sheet by more than its radius, touching nothing
      const ahead = (ball.p[0] - F.origin[0]) * F.N[0] + (ball.p[1] - F.origin[1]) * F.N[1] + (ball.p[2] - F.origin[2]) * F.N[2];
      if (!through && (native ? torn : broken > stitches.length * 0.5) && ahead > R * 1.5 && contactNow === 0) { through = true; ball.vThrough = ball.v.slice(); ball.tThrough = time; ball.impulseThrough = impulse.slice(); events.push({ t: time, kind: 'break', p: ball.p.slice(), speed: Math.hypot(...ball.v), energy: 0, mass: 0, size: cut * 2, material: 'laminated glass' }); }
      const vN = ball.v[0] * F.N[0] + ball.v[1] * F.N[1] + ball.v[2] * F.N[2];
      if (!through && !held && everTouched && vN <= 0) { held = true; events.push({ t: time, kind: 'hit', p: ball.p.slice(), speed: 0, energy: 0, mass: mb, size: 2 * R, material: 'laminated glass held' }); }
    }
  }
  function pose(i, p, q) {
    const pc = pieces[i], fm = frameOfPiece(pc, cloth.P);
    for (let k = 0; k < 3; k++) p[k] = fm.p[k] + fm.n[k] * pc.z;
    const out = qmul(qmul(fm.q, pc.rest), q0);   // the piece turns as the sheet under it has turned since rest
    q[0] = out[0]; q[1] = out[1]; q[2] = out[2]; q[3] = out[3];
    return true;
  }
  function sag() {   // the furthest the outer sheet has moved from its plane (m), along N
    let m = 0; for (let k = 0; k < (cloth.n ?? n); k++) { if (inner[k] === 1 && through) continue; const d = (cloth.P[k * 3] - F.origin[0]) * F.N[0] + (cloth.P[k * 3 + 1] - F.origin[1]) * F.N[1] + (cloth.P[k * 3 + 2] - F.origin[2]) * F.N[2]; m = Math.max(m, Math.abs(d)); }
    return m;
  }
  return {
    step, pose, sag, cloth, ball, pieces, plies: fr, stitches, tris, n, UV, inner, pinned, tEndCracks, hTot, rhoA, Et, native,
    get settled() { return settled; }, get contactTime() { return contactStart < 0 ? 0 : contactEnd - contactStart; }, eta, freq, tearStrain, concentration,
    get time() { return time; }, get torn() { return torn; }, get through() { return through; }, get held() { return held; }, get broken() { return broken; }, get events() { return events; }, impulse,
    maxStrain: () => cloth.stretch(),
  };
}
