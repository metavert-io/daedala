// Sound from the simulation, the listening half: the solvers' own events and measures turned into what a page should play.
// createSoundEvents() -> { fromSpread(events, at), fromBurn(events, at), fromEmbers(landings), fromCombustion(lights, t),
// drain() } gathers, per frame: one-shots { kind: 'crack' | 'pop' | 'whoomp' | 'thunder', at: [x, y, z], strength 0..1, size }
// and the levels of the continuous sounds { roar, roughness } (roar from the heat the flames release, roughness from how fast
// that changes: combustion noise goes with the rate of change of heat release, Strahle 1978).
export function createSoundEvents() {
  let shots = [], roar = 0, rough = 0, lastQ = 0;
  return {
    // firespread events: a crown taking fire is a whoomp (a roar swelling), louder the fiercer the cell
    fromSpread(events, at, intensityOf = () => 1000) {
      for (const e of events) if (e.kind === 'torch' || e.kind === 'crown') shots.push({ kind: 'whoomp', at: at(e), strength: Math.min(1, intensityOf(e) / 8000), size: e.kind === 'crown' ? 1 : 0.6 });
    },
    // burnstate events: limbs breaking off (a crack the size of the limb), needles catching (pops)
    fromBurn(events, at) {
      for (const e of events) {
        if (e.kind === 'break') shots.push({ kind: 'crack', at: e.centre ?? at(e), strength: Math.min(1, 0.3 + (e.mass ?? 1) / 20), size: Math.min(1, 0.2 + Math.cbrt(e.mass ?? 1) * 0.3) });
        else if (e.kind === 'catch' && Math.random() < 0.02) shots.push({ kind: 'pop', at: at(e), strength: 0.3, size: 0.2 });
      }
    },
    // ember landings: a faint tick each (a few of them)
    fromEmbers(landings) { for (const l of landings.slice(0, 6)) shots.push({ kind: 'pop', at: [l.x, l.y, l.z], strength: Math.min(1, l.temperature / 1200) * 0.4, size: 0.1 }); },
    // the combustion grid's lights (burn per quadrant): the roar and how rough it is
    fromCombustion(lights, dt) {
      const Q = lights.reduce((a, l) => a + (l.burn ?? 0), 0);
      const dQ = Math.abs(Q - lastQ) / Math.max(dt, 1e-3); lastQ = Q;
      roar += (Math.min(1, Q / 40) - roar) * Math.min(1, dt * 2);
      rough += (Math.min(1, dQ / 200) - rough) * Math.min(1, dt * 4);
    },
    thunder(at, strength = 1) { shots.push({ kind: 'thunder', at, strength, size: 1 }); },
    drain() { const s = shots; shots = []; return { shots: s, roar, roughness: rough }; },
  };
}
