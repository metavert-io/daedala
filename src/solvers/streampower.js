// Landscape evolution on the GPU, in three.js TSL (headless in Node, live in a page): tectonic uplift against river incision
// by the stream-power law, with sediment carried down the rivers and laid down in floodplains, lakes, deltas and on the sea
// floor; hillslope creep, slopes slumping to the talus angle, and valley glaciers.
//
// Rivers: the stream-power law dh/dt = U - K A^m S (n = 1), solved implicitly per cell as in Braun and Willett (2013),
// h' = (h + dt U + F h_r) / (1 + F), F = dt K A^m / L, with h_r the receiver's height from the step before (the Jacobi
// form of their upstream sweep, as in Schott et al. 2023, "Large-scale terrain authoring through interactive erosion
// simulation"). It cannot overshoot below the receiver, and its steady state is exact: S = U / (K A^m).
// Drainage area A (rain-weighted, m^2) is accumulated along steepest-descent receivers (D8) by Jacobi sweeps that carry on
// from one step to the next, so it follows a changing network within a few hundred steps.
// Depressions: the receivers are taken on a filled surface W (Planchon and Darboux 2002, iterated on the GPU the same way):
// rivers run through lakes to their spill point; a lake's floor is not eroded and traps what the river brings.
// Sediment: everything eroded travels down the receivers, one cell a step (so it is conserved exactly, with the sediment in
// transit counted), and a share G A_cell / A is laid down in each cell it passes (Yuan et al. 2019, "A new efficient method
// to solve the stream power law model taking into account sediment deposition", JGR Earth Surface). Lakes fill up; in the
// sea it settles half of the remaining depth a cell and spreads down the sea floor: deltas and shelves.
// Hillslopes: linear diffusion (creep) in flux form, stronger under the sea, and a talus limit (eight neighbours, two passes),
// both conserving mass exactly.
// Glaciers (o.ice): a mass balance b = beta (h - ELA) (capped), accumulated as an ice flux Qi along the receivers; thickness
// H = cH Qi^0.3 and half-width cW Qi^0.5 on the flow line, spread across the valley by dilation with a nearly flat ice
// surface; the bed is abraded at Kg x ice depth x ice-surface slope (a stand-in for sliding under the basal shear stress), so
// the deepest ice cuts most and valleys become U-shaped troughs, cut below sea level where the ice reaches it (fjords).
// This is a flux approximation, not a shallow-ice model: no ice dynamics, thickness follows the flux at once.
//
// createStreamPower(renderer, {
//   nx, nz, dx, height: Float32Array (m),
//   uplift: Float32Array (m/yr, or a number), erodibility: Float32Array (multiplies K; hard rock < 1, soft > 1),
//   rain: Float32Array (relative, mean about 1; weights drainage area), outlet: Uint8Array (1: an outlet held at its height;
//   default: the grid's edge cells), sea (m, sea level; cells below it are sea),
//   K (default 5e-6), m (0.45), G (1, deposition), kd (0.02 m^2/yr, hillslope creep), kdSea (2, m^2/yr, under the sea),
//   talus (degrees, 40), alluvium: { thickness: Float32Array?, softer: 3 (multiplies K where the bed is sediment) },
//   ice: { beta, maxAcc, maxAbl, Kg, cH, cW, lambda } (optional; turned on by U.iceOn), fillIters (4), accIters (4),
//   iceIters (3), lateral: { Amin (m^2), width (half-width per sqrt of drainage area; 0.008), max (m; 1200), rate (1/yr; 1e-4),
//   rise (m per m away from the river; 0.004) } (optional: valley floors planed by big rivers) })
// -> { U (uniforms: dt, upliftScale, sea, ela, iceOn, rainScale, K, m, G, kd, kdSea), step(n), readback(), setRain(Float32Array),
//      setUplift(Float32Array), setErodibility, buffers: { height, route (W, receiver), acc (A, Qi), soil (alluvium, eroded),
//      ice (surface, reach, slope, flowline), sed (in transit), exported }, NX, NZ, dx }
import { Fn, If, float, int, vec2, vec4, instancedArray, instanceIndex, uniform, max, min, clamp, select, sqrt, pow, abs, mix, smoothstep } from 'three/tsl';

// the eight neighbours: E, W, S, N, SE, SW, NE, NW (x right, z down the rows); each one's opposite
export const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]];
export const OPP = [1, 0, 3, 2, 7, 6, 5, 4];

export function createStreamPower(renderer, o) {
  const NX = o.nx, NZ = o.nz, NN = NX * NZ, l = o.dx, area = l * l;
  const arr = (v, fill = 0) => (v == null ? new Float32Array(NN).fill(typeof fill === 'number' ? fill : 0) : typeof v === 'number' ? new Float32Array(NN).fill(v) : Float32Array.from(v));
  const outlet = o.outlet ? Uint8Array.from(o.outlet) : (() => { const a = new Uint8Array(NN); for (let k = 0; k < NZ; k++) for (let i = 0; i < NX; i++) if (i === 0 || k === 0 || i === NX - 1 || k === NZ - 1) a[k * NX + i] = 1; return a; })();
  // per cell, fixed or set from the CPU: uplift (m/yr), erodibility, rain, outlet
  const inp = new Float32Array(NN * 4), up = arr(o.uplift), er = arr(o.erodibility, 1), rn = arr(o.rain, 1);
  for (let i = 0; i < NN; i++) { inp[i * 4] = up[i]; inp[i * 4 + 1] = o.erodibility ? er[i] : 1; inp[i * 4 + 2] = o.rain ? rn[i] : 1; inp[i * 4 + 3] = outlet[i]; }
  const cellIn = instancedArray(inp, 'vec4');
  const ice0 = new Float32Array(NN * 4); for (let i = 0; i < NN; i++) ice0[i * 4] = -1;
  const hA = instancedArray(arr(o.height), 'float'), hB = instancedArray(arr(o.height), 'float');
  // route per cell: (lake depth D over the bed, receiver code). The filled surface is h + D: keeping the depth rather than the
  // level means a channel that is cut down takes its filled surface down with it at once (a level would lag a cell a sweep)
  const route0 = new Float32Array(NN * 2); for (let i = 0; i < NN; i++) route0[i * 2 + 1] = -1;
  const rA = instancedArray(route0, 'vec2'), rB = instancedArray(Float32Array.from(route0), 'vec2');
  const accA = instancedArray(NN, 'vec2'), accB = instancedArray(NN, 'vec2');
  // soil per cell: alluvium thickness (m), volume removed this step (m^3), lake depth over the bed before this step (m)
  const soil0 = new Float32Array(NN * 4); if (o.alluvium?.thickness) for (let i = 0; i < NN; i++) soil0[i * 4] = o.alluvium.thickness[i];
  const soil = instancedArray(soil0, 'vec4');
  const sedA = instancedArray(NN, 'float'), sedB = instancedArray(NN, 'float'), exported = instancedArray(NN, 'float');
  const iceA = instancedArray(ice0, 'vec4'), iceB = instancedArray(Float32Array.from(ice0), 'vec4');
  const out1 = instancedArray(NN, 'vec4'), out2 = instancedArray(NN, 'vec4');
  const fpA = instancedArray(Float32Array.from(ice0), 'vec4'), fpB = instancedArray(Float32Array.from(ice0), 'vec4');
  const ice = o.ice ?? {};
  const U = {
    dt: uniform(1000), upliftScale: uniform(1), sea: uniform(o.sea ?? -1e9), ela: uniform(1e9), iceOn: uniform(0), rainScale: uniform(1),
    K: uniform(o.K ?? 5e-6), m: uniform(o.m ?? 0.45), G: uniform(o.G ?? 1), kd: uniform(o.kd ?? 0.02), kdSea: uniform(o.kdSea ?? 2),
    tanTalus: uniform(Math.tan((o.talus ?? 40) * Math.PI / 180)), softer: uniform(o.alluvium?.softer ?? 3), eps: uniform(o.eps ?? 2e-3),
    beta: uniform(ice.beta ?? 0.004), maxAcc: uniform(ice.maxAcc ?? 1.2), maxAbl: uniform(ice.maxAbl ?? 6), Kg: uniform(ice.Kg ?? 6e-5),
    cH: uniform(ice.cH ?? 3), cW: uniform(ice.cW ?? 0.25), lambda: uniform(ice.lambda ?? 0.06), maxReach: uniform(ice.maxReach ?? 1500), seaDeposit: uniform(0.5), depSlope: uniform(o.depSlope ?? 0.004), pitFill: uniform(o.pitFill ?? 3), waveBase: uniform(o.waveBase ?? 0.5), seaShare: uniform(o.seaShare ?? 1), Acrit: uniform(o.Acrit ?? 0),
    latAmin: uniform(o.lateral?.Amin ?? 1e30), latWidth: uniform(o.lateral?.width ?? 0.008), latMax: uniform(o.lateral?.max ?? 1200), latRate: uniform(o.lateral?.rate ?? 1e-4), latRise: uniform(o.lateral?.rise ?? 0.004),
  };
  const ix = () => int(instanceIndex).mod(NX), iz = () => int(instanceIndex).div(NX);
  const at = (x, z) => clamp(z, 0, NZ - 1).mul(NX).add(clamp(x, 0, NX - 1));
  const inside = (x, z) => x.greaterThanEqual(0).and(x.lessThan(NX)).and(z.greaterThanEqual(0)).and(z.lessThan(NZ));
  const DIST = DIRS.map(([a, b]) => l * Math.hypot(a, b));
  const isSea = h => h.lessThan(U.sea);

  // 1. fill: W = h at outlets and in the sea, else max(h, the lowest neighbour's W + eps x distance); kept as D = W - h
  const fillPass = (src, dst) => Fn(() => {
    const x = ix(), z = iz(), i = instanceIndex, h = hA.element(i), fixed = cellIn.element(i).w.greaterThan(0.5).or(isSea(h));
    const lo = DIRS.reduce((m, [a, b], k) => { const nx = x.add(a), nz = z.add(b), j = at(nx, nz); return min(m, select(inside(nx, nz), hA.element(j).add(src.element(j).x).add(U.eps.mul(DIST[k] / l)), float(1e9))); }, float(1e9));
    dst.element(i).assign(vec2(select(fixed, float(0), max(lo.sub(h), 0)), src.element(i).y));
  })().compute(NN);
  const fillAB = fillPass(rA, rB), fillBA = fillPass(rB, rA);

  // 2. receivers, on W: steepest descent (land), steepest descent of the sea floor (sea), 8 at an outlet, -1 if none
  const recvPass = Fn(() => {
    const x = ix(), z = iz(), i = instanceIndex, h = hA.element(i), w = h.add(rA.element(i).x), outl = cellIn.element(i).w.greaterThan(0.5), sea = isSea(h);
    const best = float(0).toVar(), code = float(-1).toVar();
    DIRS.forEach(([a, b], k) => {
      const nx = x.add(a), nz = z.add(b), j = at(nx, nz);
      const s = select(sea, h.sub(hA.element(j)), w.sub(hA.element(j).add(rA.element(j).x))).div(DIST[k]);
      If(inside(nx, nz).and(s.greaterThan(best)), () => { best.assign(s); code.assign(k); });
    });
    rA.element(i).y.assign(select(outl, float(8), code));
  })().compute(NN);

  // 3. accumulate drainage (rain-weighted area, m^2) and ice flux (m^3/yr) from the cells that drain here
  const iceBalance = (h, sea) => select(sea, U.maxAbl.mul(-4), clamp(U.beta.mul(h.sub(U.ela)), U.maxAbl.negate(), U.maxAcc)).mul(U.iceOn);
  const accPass = (src, dst) => Fn(() => {
    const x = ix(), z = iz(), i = instanceIndex, h = hA.element(i);
    const sum = DIRS.reduce((s, [a, b], k) => {
      const nx = x.add(a), nz = z.add(b), j = at(nx, nz);
      return s.add(select(inside(nx, nz).and(rA.element(j).y.equal(OPP[k])), src.element(j), vec2(0)));
    }, vec2(0));
    const own = cellIn.element(i).z.mul(U.rainScale).mul(area);
    dst.element(i).assign(vec2(sum.x.add(own), max(sum.y.add(iceBalance(h, isSea(h)).mul(area)), 0)));
  })().compute(NN);
  const accAB = accPass(accA, accB), accBA = accPass(accB, accA);

  // 4. glaciers: on the flow line (where ice flux is) the ice surface, half-width and surface slope; across the valley each
  //    cell takes the flow-line cell (its seed) whose surface, dropping by lambda per metre of true distance, stands highest
  //    within that seed's half-width. Propagated a cell a pass from the pass before (never from itself, so ice that stops
  //    being fed fades). Per cell: (seed index or -1, seed's surface, seed's half-width, seed's slope).
  const rcvOf = (x, z, code) => { let j = int(instanceIndex); DIRS.forEach(([a, b], k) => { j = select(code.equal(k), at(x.add(a), z.add(b)), j); }); return j; };
  const distOf = code => DIRS.reduce((d, _, k) => select(code.equal(k), float(DIST[k]), d), float(l));
  const seedDist = (x, z, q) => { const qi = int(q), qx = qi.mod(NX), qz = qi.div(NX); return sqrt(float(x.sub(qx)).mul(float(x.sub(qx))).add(float(z.sub(qz)).mul(float(z.sub(qz))))).mul(l); };
  const iceSeed = (x, z, i) => {
    const q = accA.element(i).y, h = hA.element(i), code = rA.element(i).y, r = rcvOf(x, z, code);
    const H = min(U.cH.mul(pow(max(q, 1), 0.3)), 900), slope = max(h.add(rA.element(i).x).sub(hA.element(r).add(rA.element(r).x)), 0).div(distOf(code));
    return select(q.greaterThan(1e4).and(U.iceOn.greaterThan(0.5)).and(isSea(h).not()), vec4(float(i), h.add(H), min(U.cW.mul(sqrt(q)), U.maxReach), max(slope, 0.01)), vec4(-1, -1e9, 0, 0));
  };
  const iceSurface = (x, z, c) => c.y.sub(U.lambda.mul(seedDist(x, z, c.x)));
  const icePass = (src, dst) => Fn(() => {
    const x = ix(), z = iz(), i = instanceIndex, best = iceSeed(x, z, i).toVar(), bestS = best.y.toVar();
    DIRS.forEach(([a, b]) => {
      const nx = x.add(a), nz = z.add(b), n = src.element(at(nx, nz)), d = seedDist(x, z, n.x), sN = n.y.sub(U.lambda.mul(d));
      If(inside(nx, nz).and(n.x.greaterThanEqual(0)).and(d.lessThan(n.z)).and(sN.greaterThan(bestS)), () => { best.assign(n); bestS.assign(sN); });
    });
    dst.element(i).assign(best);
  })().compute(NN);
  const iceAB = icePass(iceA, iceB), iceBA = icePass(iceB, iceA);

  // 4b. valley floors (o.lateral): big rivers swing across their valleys over time and plane them flat (lateral erosion);
  //     every channel cell with drainage above Amin seeds a floor at its water level, half as wide as width x sqrt(A)
  //     (capped at max), rising by `rise` per metre away from the river; cells above it within reach are planed down toward
  //     it at `rate` per year of the excess (the material goes down the river as sediment). Spread like the glaciers.
  const fpSeed = (x, z, i) => {
    const A = accA.element(i).x, h = hA.element(i), D = rA.element(i).x;
    return select(A.greaterThan(U.latAmin).and(isSea(h).not()).and(cellIn.element(i).w.lessThan(0.5)), vec4(float(i), h.add(D), min(U.latWidth.mul(sqrt(A)), U.latMax), 0), vec4(-1, -1e9, 0, 0));
  };
  const fpPass = (src, dst) => Fn(() => {
    const x = ix(), z = iz(), i = instanceIndex, best = fpSeed(x, z, i).toVar(), bestD = select(best.x.greaterThanEqual(0), float(0), float(1e9)).toVar();
    DIRS.forEach(([a, b]) => {
      const nx = x.add(a), nz = z.add(b), n = src.element(at(nx, nz)), d = seedDist(x, z, n.x);
      // the nearest seed within its reach (a cell between two rivers takes the nearer)
      If(inside(nx, nz).and(n.x.greaterThanEqual(0)).and(d.lessThan(n.z)).and(d.lessThan(bestD)), () => { best.assign(n); bestD.assign(d); });
    });
    dst.element(i).assign(best);
  })().compute(NN);
  const fpAB = fpPass(fpA, fpB), fpBA = fpPass(fpB, fpA);

  // 5. erode: uplift, then river incision (implicit) where no lake or ice stands, and glacial abrasion under the ice; what is
  //    removed (m^3) goes to soil.y for the sediment pass; sediment (alluvium) is removed before rock and is softer
  const erodePass = Fn(() => {
    const x = ix(), z = iz(), i = instanceIndex, h = hA.element(i), cin = cellIn.element(i), outl = cin.w.greaterThan(0.5), sea = isSea(h);
    const rt = rA.element(i), code = rt.y, r = rcvOf(x, z, code), wr = hA.element(r).add(rA.element(r).x), L = distOf(code);
    const hu = select(outl, h, h.add(cin.x.mul(U.upliftScale).mul(U.dt)));
    const ic = iceA.element(i), iceD = select(ic.x.greaterThanEqual(0), max(iceSurface(x, z, ic).sub(h), 0), float(0)).mul(U.iceOn);
    const lake = rt.x.greaterThan(0.05);
    const al = soil.element(i).x, Kc = U.K.mul(cin.y).mul(select(al.greaterThan(0.5), U.softer, float(1)));
    // channels begin at a critical drainage area (Acrit; 0 off): above it the stream-power law, below it the hillslope
    // only creeps (smooth convex hilltops with channels in the hollows between, as on real soil-mantled hills)
    const Ai = max(accA.element(i).x, area), head = select(U.Acrit.greaterThan(0), clamp(Ai.div(U.Acrit).sub(0.5).mul(2), 0, 1), float(1));
    const F = U.dt.mul(Kc).mul(pow(Ai, U.m)).mul(head).div(L);
    const river = code.greaterThanEqual(0).and(code.lessThan(8)).and(sea.not()).and(lake.not()).and(outl.not()).and(iceD.lessThan(5)).and(wr.lessThan(hu));
    const hf = select(river, hu.add(F.mul(wr)).div(F.add(1)), hu);
    const glacial = min(U.Kg.mul(iceD).mul(ic.w).mul(U.dt), iceD.mul(0.02)).mul(select(outl, float(0), float(1)));
    // lateral planation toward the valley floor of the nearest big river
    const fp = fpA.element(i), floor = fp.y.add(U.latRise.mul(seedDist(x, z, fp.x)));
    const planed = select(fp.x.greaterThanEqual(0).and(outl.not()).and(lake.not()), max(hf.sub(floor), 0).mul(min(U.latRate.mul(U.dt), 0.5)), float(0));
    const hn = hf.sub(glacial).sub(planed), removed = max(hu.sub(hn), 0);
    hB.element(i).assign(hn);
    soil.element(i).assign(vec4(max(al.sub(removed), 0), removed.mul(area), rt.x, soil.element(i).w));
  })().compute(NN);

  // 6. sediment: what arrives from upstream (last step's outflow) plus what was removed here; a share is laid down, the rest
  //    moves to the receiver next step; outlets export it all
  const sedPass = (src, dst) => Fn(() => {
    const x = ix(), z = iz(), i = instanceIndex, h = hB.element(i), rt = rA.element(i), code = rt.y, outl = code.equal(8);
    const come = DIRS.reduce((s, [a, b], k) => { const nx = x.add(a), nz = z.add(b), j = at(nx, nz); return s.add(select(inside(nx, nz).and(rA.element(j).y.equal(OPP[k])), src.element(j), float(0))); }, float(0));
    // (what this cell sent last step goes to its receiver of last step, which picks it up only if it is still this cell's
    // receiver: a cell left with no receiver keeps it, an outlet exports it, so nothing in transit is lost)
    const kept = select(code.lessThan(0).or(outl), src.element(i), float(0));
    // (soil.w: sediment brought from beyond the grid, m^3/yr: a big river's load from its catchment upstream)
    const avail = come.add(soil.element(i).y).add(kept).add(soil.element(i).w.mul(U.dt));
    const sea = isSea(h), lakeDepth = soil.element(i).z, A = max(accA.element(i).x, area);
    const landShare = min(U.G.mul(area).div(A), 1);
    // on land a cell is never built up above its receiver (as it was before this step) plus a gentle transport slope: a big
    // parcel of sediment arriving at once spreads down the valley instead of piling into a spike
    const r = rcvOf(x, z, code), roof = hA.element(r).add(rA.element(r).x).add(U.depSlope.mul(distOf(code)));
    const landCap = max(roof.sub(h), 0).mul(area);
    // in the sea: down to the wave base, a share each cell (so it thins offshore); where a big river runs in (drainage above
    // 5e7 to 1e9 m^2) up to just above the sea, most of it: a delta that builds land
    const big = smoothstep(5e7, 1e9, A), target = U.sea.sub(U.waveBase).add(big.mul(U.waveBase.add(0.8)));
    const want = select(sea, min(avail.mul(mix(U.seaShare, 0.4, big)), max(target.sub(h), 0).mul(U.seaDeposit).mul(area)),
      select(lakeDepth.greaterThan(0.05), min(avail, lakeDepth.mul(area)), min(avail.mul(landShare), landCap)));
    // a cell with no way down (a pit the fill has not reached yet) takes up to its depth plus pitFill (3 m) a step; the rest
    // waits in it (kept next step) rather than piling into a spike
    const dep = select(outl, float(0), select(code.lessThan(0), min(avail, lakeDepth.add(U.pitFill).mul(area)), want));
    const leave = avail.sub(dep);
    hB.element(i).assign(h.add(dep.div(area)));
    soil.element(i).x.addAssign(dep.div(area));
    dst.element(i).assign(select(outl, float(0), leave));
    If(outl, () => { exported.element(i).addAssign(leave); });
  })().compute(NN);
  const sedAB = sedPass(sedA, sedB), sedBA = sedPass(sedB, sedA);

  // 7. creep: linear diffusion in flux form (each face's flux computed the same way from both sides: exact mass balance),
  //    kd on land, kdSea where either side is under the sea; the step is split to stay stable
  const diffPass = (src, dst) => Fn(() => {
    const x = ix(), z = iz(), i = instanceIndex, h = src.element(i), seaH = isSea(h);
    const flux = [[1, 0], [-1, 0], [0, 1], [0, -1]].reduce((s, [a, b]) => {
      const nx = x.add(a), nz = z.add(b), hj = src.element(at(nx, nz)), kd = min(select(seaH.or(isSea(hj)), U.kdSea, U.kd), U.kdMax);
      return s.add(select(inside(nx, nz), kd.mul(hj.sub(h)), float(0)));
    }, float(0));
    dst.element(i).assign(h.add(flux.mul(U.subDt).div(l * l)));
  });
  U.subDt = uniform(1); U.kdMax = uniform(1);
  const diffBA = diffPass(hB, hA)().compute(NN), diffAB = diffPass(hA, hB)().compute(NN);

  // 8. talus: share of the excess over the talus slope toward each of eight neighbours leaves (from hA), then is applied in
  //    place (each cell reads only its own height and its neighbours' outflows)
  const slide = Fn(() => {
    const x = ix(), z = iz(), i = instanceIndex, b = hA.element(i);
    const ex = DIRS.map(([a, c], k) => { const nx = x.add(a), nz = z.add(c); return select(inside(nx, nz), max(b.sub(hA.element(at(nx, nz))).sub(U.tanTalus.mul(DIST[k])), 0.0), float(0)); });
    const sum = ex.reduce((t, e) => t.add(e), float(0)), most = ex.reduce((t, e) => max(t, e), float(0));
    const k = select(sum.greaterThan(1e-9), most.mul(0.25).div(max(sum, 1e-9)), float(0));
    out1.element(i).assign(vec4(ex[0], ex[1], ex[2], ex[3]).mul(k));
    out2.element(i).assign(vec4(ex[4], ex[5], ex[6], ex[7]).mul(k));
  })().compute(NN);
  const settle = Fn(() => {
    const x = ix(), z = iz(), i = instanceIndex, o1 = out1.element(i), o2 = out2.element(i);
    const leave = o1.x.add(o1.y).add(o1.z).add(o1.w).add(o2.x).add(o2.y).add(o2.z).add(o2.w);
    const come = DIRS.map(([a, c], k) => { const j = at(x.add(a), z.add(c)), back = OPP[k], src = back < 4 ? out1.element(j) : out2.element(j); return select(inside(x.add(a), z.add(c)), src[['x', 'y', 'z', 'w'][back % 4]], float(0)); }).reduce((t, e) => t.add(e), float(0));
    hA.element(i).assign(hA.element(i).sub(leave).add(come));
  })().compute(NN);

  const fillIters = o.fillIters ?? 4, accIters = o.accIters ?? 4, iceIters = o.iceIters ?? 3;
  let sedParity = 0, steps = 0;
  // one step of dt years (U.dt): fill, route, accumulate, glaciers, erode, sediment, creep, talus. Fill, accumulation and the
  // glaciers carry on from the step before (their Jacobi sweeps converge over steps).
  function step(n = 1) {
    // creep stability: kd dt / dx^2 <= 0.2 per substep, with at most 3 substeps; beyond that the creep saturates at the
    // fastest stable rate (on a long step, marine creep then smooths the sea floor at the grid scale each step)
    const kmax = Math.max(U.kd.value, U.kdSea.value), sub = Math.min(3, Math.max(1, Math.ceil(kmax * U.dt.value / (0.2 * l * l))));
    const nsub = sub % 2 === 0 ? sub + 1 : sub;
    U.subDt.value = U.dt.value / nsub; U.kdMax.value = 0.2 * l * l / U.subDt.value;
    for (let s = 0; s < n; s++) {
      const passes = [];
      for (let k = 0; k < fillIters; k += 2) passes.push(fillAB, fillBA);
      passes.push(recvPass);
      for (let k = 0; k < accIters; k += 2) passes.push(accAB, accBA);
      if (U.iceOn.value > 0.5) for (let k = 0; k < iceIters; k++) passes.push(iceAB, iceBA);
      if (o.lateral) for (let k = 0; k < 2; k++) passes.push(fpAB, fpBA);
      passes.push(erodePass, sedParity ? sedBA : sedAB);
      sedParity ^= 1;
      // creep from hB: an odd number of substeps ends in hA, an even number in hB (then one more copy-free pass back)
      // (an even count would end in hB: then the last substep is split in two, a third pass back into hA)
      for (let k = 0; k < nsub; k++) passes.push(k % 2 === 0 ? diffBA : diffAB);
      passes.push(slide, settle);
      renderer.compute(passes);
      steps++;
    }
  }
  // sediment brought in from beyond the grid, m^3/yr per cell (the fourth channel of soil)
  function setSedimentSource(values) { const a = soil.value.array; for (let i = 0; i < NN; i++) a[i * 4 + 3] = values[i]; soil.value.needsUpdate = true; }
  function setInput(component, values) {
    const a = cellIn.value.array; for (let i = 0; i < NN; i++) a[i * 4 + component] = values[i]; cellIn.value.needsUpdate = true;
  }
  async function readback() {
    const get = async b => new Float32Array(await renderer.getArrayBufferAsync(b.value));
    const [h, route, acc, sl, sedC, ex, ic] = await Promise.all([get(hA), get(rA), get(accA), get(soil), get(sedParity ? sedB : sedA), get(exported), get(iceA)]);
    const iceNow = U.iceOn.value > 0.5;
    const W = new Float32Array(NN), rcv = new Int8Array(NN), A = new Float32Array(NN), Qi = new Float32Array(NN), alluvium = new Float32Array(NN), iceDepth = new Float32Array(NN);
    for (let i = 0; i < NN; i++) { W[i] = h[i] + route[i * 2]; rcv[i] = route[i * 2 + 1]; A[i] = acc[i * 2]; Qi[i] = acc[i * 2 + 1]; alluvium[i] = sl[i * 4]; const q = ic[i * 4]; iceDepth[i] = iceNow && q >= 0 ? Math.max(0, ic[i * 4 + 1] - U.lambda.value * Math.hypot((i % NX) - (q % NX), Math.floor(i / NX) - Math.floor(q / NX)) * l - h[i]) : 0; }
    let transit = 0, exp = 0; for (let i = 0; i < NN; i++) { transit += sedC[i]; exp += ex[i]; }
    return { height: h.slice(0, NN), filled: W, receiver: rcv, area: A, iceFlux: Qi, alluvium, iceDepth, transit, exported: exp, steps };
  }
  return {
    NX, NZ, NN, dx: l, U, step, readback,
    get steps() { return steps; },
    setSedimentSource, setUplift: v => setInput(0, v), setErodibility: v => setInput(1, v), setRain: v => setInput(2, v), setOutlet: v => setInput(3, v),
    // the sediment in transit is in whichever buffer the next sediment pass reads
    buffers: { height: hA, route: rA, acc: accA, soil, ice: iceA, get sed() { return sedParity ? sedB : sedA; }, exported, cellIn },
  };
}
