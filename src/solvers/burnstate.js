// Burning, piece by piece: needles, twigs, limbs and the bole of a tree (or any fuel described as elements), each heated by
// the flame round it, drying, catching, burning down to char and the char glowing away, and limbs breaking off when the wood
// that holds them has burned through. Plain JavaScript (browser-safe: daedala/solvers/burnstate), so a page runs the trees
// near the camera and an op or a test runs the same code.
//
// The physics, per kilogram of an element: the flux it takes in (kW/m^2) acts on its surface, sav / density square metres per
// kilogram (a needle 8, a 2 cm limb 0.4, a 60 cm bole 0.013), so thin fuel heats far faster. It catches once it has taken in
// its heat of preignition, Q_ig = 250 + 1116 M kJ/kg (Rothermel 1972; M its moisture as a share of dry mass): the water
// driven off and the wood brought to ignition. Burning, it loses its volatiles at the rate its surface takes in heat over the
// heat of gasification (about 2 MJ/kg, Drysdale) plus a little from its own flame, leaving a share of char (charYield);
// the char then glows away where air reaches it (fast on needles, slowly on thick wood). Thin fuel burns right through; a
// thick element only as deep as the heat gets in: its shell within a charring depth that the flux drives in and the char's
// insulation slows. An element's state: 0 sound, 1 scorched (heating: needles brown, bark blistering), 2 burning, 3 charred (no
// volatiles left), 4 gone (consumed). A limb breaks off when the element it hangs from has lost breakShare of its mass.
//
// createBurnState({ mass, sav, moisture, density?, parent (Int32Array, the element each hangs from, -1 none), limb (Int32Array,
// the limb each belongs to, -1 the bole), P (Float32Array x, y, z), charYield: 0.25, breakShare: 0.6, gasification: 2000,
// charRate: 0.004 (1/s, the char's glow), selfFlux: 15 (kW/m^2 an element's own flame gives back) })
// -> { step(flux, dt) (flux: a number, a Float32Array per element, or a function (i) => kW/m^2), state (Uint8Array), mass
// (Float32Array left), heat (kJ absorbed so far, per element), volatileLeft, charLeft, events (since the last step: { kind:
// 'catch' | 'break' | 'out', element, limb?, mass?, centre? }), limbOf(i), time }
export const preignition = M => 250 + 1116 * M;   // kJ/kg, Rothermel (1972)

export function createBurnState(o) {
  const n = o.mass.length, density = o.density ?? 500, charYield = o.charYield ?? 0.25, breakShare = o.breakShare ?? 0.6;
  const Lg = o.gasification ?? 2000, charRate = o.charRate ?? 0.004, selfFlux = o.selfFlux ?? 15;
  const mass0 = Float32Array.from(o.mass), sav = Float32Array.from(o.sav), M = o.moisture ? Float32Array.from(o.moisture) : new Float32Array(n).fill(0.1);
  const parent = o.parent ? Int32Array.from(o.parent) : new Int32Array(n).fill(-1), limb = o.limb ? Int32Array.from(o.limb) : new Int32Array(n).fill(-1);
  const P = o.P ?? new Float32Array(n * 3);
  const state = new Uint8Array(n), heat = new Float32Array(n), vol = new Float32Array(n), chr = new Float32Array(n), mass = new Float32Array(n), burnT = new Float32Array(n), depth = new Float32Array(n);
  const qig = new Float32Array(n), area = new Float32Array(n);
  for (let i = 0; i < n; i++) { vol[i] = mass0[i] * (1 - charYield); chr[i] = 0; mass[i] = mass0[i]; qig[i] = preignition(M[i]); area[i] = sav[i] / density; }
  // the elements of each limb, and the element each limb hangs from (its first, nearest the trunk)
  const limbs = new Map();
  for (let i = 0; i < n; i++) if (limb[i] >= 0) { if (!limbs.has(limb[i])) limbs.set(limb[i], []); limbs.get(limb[i]).push(i); }
  const base = new Map(), broken = new Set();
  for (const [l, els] of limbs) { let b = els[0]; for (const e of els) if (parent[e] < 0 || limb[parent[e]] !== l) { b = e; break; } base.set(l, b); }
  let time = 0, events = [];
  // the share of an element that can burn so far: thin fuel (radius under 2 mm) all of it; thicker, its shell within the
  // charring depth, which the flux drives in (q / (rho (c dT + L)): about 8 mm/min at 100 kW/m^2 at first) and the char's
  // insulation slows (as the square root of time)
  const shellShare = i => { const r = 2 / Math.max(sav[i], 1e-6); if (r < 0.002 || depth[i] >= r) return 1; const inner = (r - depth[i]) / r; return 1 - inner * inner; };
  function step(flux, dt) {
    events = [];
    const q = typeof flux === 'number' ? () => flux : typeof flux === 'function' ? flux : i => flux[i];
    for (let i = 0; i < n; i++) {
      if (state[i] === 4) continue;
      const qi = Math.max(0, q(i));
      if (state[i] <= 1) {
        // heating and drying
        heat[i] += qi * area[i] * dt;
        if (state[i] === 0 && heat[i] > 0.1 * qig[i]) state[i] = 1;
        if (heat[i] >= qig[i]) { state[i] = 2; burnT[i] = time; events.push({ kind: 'catch', element: i }); }
        continue;
      }
      if (state[i] === 2) {
        // volatiles: as fast as the surface takes in heat, from outside and from its own flame, within the charred shell
        const since = Math.max(time - burnT[i], dt);
        depth[i] += 1.4e-6 * (qi + selfFlux) * 0.5 * Math.sqrt(60 / Math.max(since, 1)) * dt;
        const loss = Math.min(vol[i], (qi + selfFlux) * area[i] / Lg * mass0[i] * dt);
        const avail = mass0[i] * (1 - charYield) * shellShare(i) - (mass0[i] * (1 - charYield) - vol[i]);
        const lost = Math.max(0, Math.min(loss, avail));
        vol[i] -= lost; chr[i] += lost * charYield / (1 - charYield);
        if (vol[i] <= 1e-6 * mass0[i]) state[i] = 3;
      }
      if (state[i] >= 2) {
        // the char glows away where air gets at it (thin first: by its surface)
        chr[i] = Math.max(0, chr[i] - chr[i] * charRate * Math.min(40, Math.max(0.05, area[i] / 0.4)) * dt);
        if (state[i] === 3 && chr[i] < 0.02 * mass0[i] * charYield) { state[i] = 4; events.push({ kind: 'out', element: i }); }
      }
      mass[i] = state[i] < 2 ? mass0[i] : vol[i] / (1 - charYield) + chr[i];   // (unburnt wood still holds its char-to-be)
    }
    // limbs that have burned through where they hang
    for (const [l, b] of base) {
      if (broken.has(l)) continue;
      if (mass[b] < (1 - breakShare) * mass0[b]) {
        broken.add(l);
        const els = limbs.get(l); let m = 0; const c = [0, 0, 0];
        for (const e of els) { m += mass[e]; c[0] += P[e * 3] * mass[e]; c[1] += P[e * 3 + 1] * mass[e]; c[2] += P[e * 3 + 2] * mass[e]; }
        events.push({ kind: 'break', limb: l, element: b, mass: m, centre: m > 0 ? c.map(v => v / m) : [P[b * 3], P[b * 3 + 1], P[b * 3 + 2]], elements: els });
      }
    }
    time += dt;
    return events;
  }
  return {
    step, state, mass, heat, get events() { return events; }, get time() { return time; },
    volatileLeft: () => vol.reduce((a, b) => a + b, 0), charLeft: () => chr.reduce((a, b) => a + b, 0),
    limbOf: i => limb[i], broken,
  };
}
