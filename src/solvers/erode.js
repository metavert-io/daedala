// Erosion of a height field on the GPU, in three.js TSL (runs headless here and live in a page).
//
// Hydraulic: the pipe model of Mei, Decaudin and Hu (2007), "Fast hydraulic erosion simulation and visualization on GPU".
// Rain fills a water layer; water flows between cells through four virtual pipes driven by the difference in surface height;
// it carries sediment up to a capacity C = Kc * max(sin(slope), minSlope) * speed * min(depth, maxDepth): where it carries less, it dissolves
// the bed (rate Ks, times the cell's softness), where more, it drops it (rate Kd); sediment moves with the water through the
// same pipes (so it is conserved exactly); water evaporates (Ke). Thermal: wherever the bed is steeper than the talus angle toward any of its eight neighbours,
// material slides down, a share (thermalRate) of the excess a step, in two passes so it is exactly conserved. Cells whose bed
// is below the sea level keep their water surface at it (rivers end there).
//
// createErode(renderer, { nx, nz, dx, bed: Float32Array, softness?: Float32Array (per cell, multiplies Ks), rain (m/s, or
// rainMap per cell), Kc, Ks, Kd, Ke, minSlope, maxDepth, talus (radians), thermalRate, sea (or null), pipe }) ->
//   { step(dt, n), readback(), U }
import { Fn, If, float, int, vec2, vec4, instancedArray, instanceIndex, uniform, max, min, clamp, select, sqrt, length, floor, mix } from 'three/tsl';

const G = 9.81;

export function createErode(renderer, o) {
  const NX = o.nx, NZ = o.nz, NN = NX * NZ, l = o.dx;
  const f32 = (a, fill = 0) => instancedArray(a ? Float32Array.from(a) : new Float32Array(NN).fill(fill), 'float');
  const bA = f32(o.bed), bB = f32(o.bed), dA = f32(o.water), dB = f32(), sA = f32(), sB = f32(), acc = f32();
  const flux = instancedArray(NN, 'vec4'), vel = instancedArray(NN, 'vec2'), out1 = instancedArray(NN, 'vec4'), out2 = instancedArray(NN, 'vec4');
  // per cell: softness (multiplies Ks), rain (m/s)
  const info = new Float32Array(NN * 2);
  for (let i = 0; i < NN; i++) { info[i * 2] = o.softness?.[i] ?? 1; info[i * 2 + 1] = o.rainMap?.[i] ?? o.rain ?? 0; }
  const cellIn = instancedArray(info, 'vec2').toReadOnly();
  const U = {
    dt: uniform(0.05), Kc: uniform(o.Kc ?? 1), Ks: uniform(o.Ks ?? 0.3), Kd: uniform(o.Kd ?? 0.3), Ke: uniform(o.Ke ?? 0.02),
    minSlope: uniform(o.minSlope ?? 0.05), tanTalus: uniform(Math.tan(o.talus ?? 0.6)), thermalRate: uniform(o.thermalRate ?? 0.1),
    sea: uniform(o.sea ?? -1e30), rainScale: uniform(1), maxDepth: uniform(o.maxDepth ?? 1),
  };
  const ix = () => int(instanceIndex).mod(NX), iz = () => int(instanceIndex).div(NX);
  const at = (x, z) => clamp(z, 0, NZ - 1).mul(NX).add(clamp(x, 0, NX - 1));
  const inside = (x, z) => x.greaterThanEqual(0).and(x.lessThan(NX)).and(z.greaterThanEqual(0)).and(z.lessThan(NZ));
  const pipeA = (o.pipe ?? 1) * l * l;   // pipe cross-section (m^2): l^2 as Mei et al.

  // 1. rain, then the outflow through each pipe (left, right, back, front): driven by the surface step, never negative, and
  //    scaled down so a cell never sends more water than it has. The grid's edges are walls.
  const rainFlux = Fn(() => {
    const x = ix(), z = iz(), i = instanceIndex;
    const d1 = dA.element(i).add(cellIn.element(i).y.mul(U.rainScale).mul(U.dt));   // (the rain is added for good in pass 2)
    const h = bA.element(i).add(d1), f = flux.element(i).toVar();
    const pipe = (nx, nz, cur) => {
      const j = at(nx, nz), hn = bA.element(j).add(dA.element(j)).add(cellIn.element(j).y.mul(U.rainScale).mul(U.dt));
      return select(inside(nx, nz), max(cur.add(U.dt.mul(pipeA * G / l).mul(h.sub(hn))), 0.0), float(0));
    };
    const nf = vec4(pipe(x.sub(1), z, f.x), pipe(x.add(1), z, f.y), pipe(x, z.sub(1), f.z), pipe(x, z.add(1), f.w)).toVar();
    const total = nf.x.add(nf.y).add(nf.z).add(nf.w);
    const K = min(float(1), d1.mul(l * l).div(max(total.mul(U.dt), 1e-12)));
    flux.element(i).assign(nf.mul(K));
  })().compute(NN);

  // 2. new depth from the net flow, and velocity from the mean flow through the cell
  const water = Fn(() => {
    const x = ix(), z = iz(), i = instanceIndex, f = flux.element(i);
    const fromL = select(inside(x.sub(1), z), flux.element(at(x.sub(1), z)).y, float(0)), fromR = select(inside(x.add(1), z), flux.element(at(x.add(1), z)).x, float(0));
    const fromB = select(inside(x, z.sub(1)), flux.element(at(x, z.sub(1))).w, float(0)), fromF = select(inside(x, z.add(1)), flux.element(at(x, z.add(1))).z, float(0));
    const d1 = dA.element(i).add(cellIn.element(i).y.mul(U.rainScale).mul(U.dt)), d2 = max(d1.add(U.dt.mul(fromL.add(fromR).add(fromB).add(fromF).sub(f.x.add(f.y).add(f.z).add(f.w))).div(l * l)), 0.0);
    dB.element(i).assign(d2);
    const mean = d1.add(d2).mul(0.5);
    const wx = fromL.sub(f.x).add(f.y).sub(fromR).mul(0.5), wz = fromB.sub(f.z).add(f.w).sub(fromF).mul(0.5);
    vel.element(i).assign(select(mean.greaterThan(1e-4), vec2(wx, wz).div(mean.mul(l)), vec2(0)));
  })().compute(NN);

  // 3. dissolve or deposit toward the capacity of the moving water
  const exchange = Fn(() => {
    const x = ix(), z = iz(), i = instanceIndex;
    const gx = bA.element(at(x.add(1), z)).sub(bA.element(at(x.sub(1), z))).div(2 * l), gz = bA.element(at(x, z.add(1))).sub(bA.element(at(x, z.sub(1)))).div(2 * l);
    const g2 = gx.mul(gx).add(gz.mul(gz)), sinA = sqrt(g2.div(g2.add(1)));
    const b = bA.element(i), s = sA.element(i), v = vel.element(i);
    // below the sea the water is still: it carries nothing and drops what it brought
    // (the depth that counts is capped, or a pit full of water would carry ever more and dig ever deeper)
    const C = select(b.lessThan(U.sea), float(0), U.Kc.mul(max(sinA, U.minSlope)).mul(length(v)).mul(min(dB.element(i), U.maxDepth)));
    // never dissolve below half the drop to the lowest neighbour in one step: channels deepen, pits do not open
    const low = min(min(bA.element(at(x.add(1), z)), bA.element(at(x.sub(1), z))), min(bA.element(at(x, z.add(1))), bA.element(at(x, z.sub(1)))));
    const dis = min(U.Ks.mul(cellIn.element(i).x).mul(max(C.sub(s), 0.0)), max(b.sub(low).mul(0.5), 0.0)), dep = U.Kd.mul(max(s.sub(C), 0.0));
    bB.element(i).assign(b.sub(dis).add(dep));
    sB.element(i).assign(s.add(dis).sub(dep));
  })().compute(NN);

  // 4. sediment moves with the water, through the same pipes: a cell sends the share of its sediment that its water sends
  //    (outflow x dt / the water it had), so sediment is conserved exactly
  const d1At = j => dA.element(j).add(cellIn.element(j).y.mul(U.rainScale).mul(U.dt));
  const sent = (j, comp) => { const w = flux.element(j)[comp].mul(U.dt).div(max(d1At(j).mul(l * l), 1e-12)); return sB.element(j).mul(min(w, 1.0)); };
  const carry = Fn(() => {
    const x = ix(), z = iz(), i = instanceIndex, f = flux.element(i);
    const keep = sB.element(i).mul(max(float(1).sub(f.x.add(f.y).add(f.z).add(f.w).mul(U.dt).div(max(d1At(i).mul(l * l), 1e-12))), 0.0));
    const come = select(inside(x.sub(1), z), sent(at(x.sub(1), z), 'y'), float(0)).add(select(inside(x.add(1), z), sent(at(x.add(1), z), 'x'), float(0)))
      .add(select(inside(x, z.sub(1)), sent(at(x, z.sub(1)), 'w'), float(0))).add(select(inside(x, z.add(1)), sent(at(x, z.add(1)), 'z'), float(0)));
    sA.element(i).assign(keep.add(come));
  })().compute(NN);
  // 4b. water evaporates; the sea keeps its level; discharge is accumulated (for river maps)
  const evaporate = Fn(() => {
    const i = instanceIndex, v = vel.element(i), b = bB.element(i), d = dB.element(i).mul(max(float(1).sub(U.Ke.mul(U.dt)), 0.0));
    dA.element(i).assign(select(b.lessThan(U.sea), max(U.sea.sub(b), d), d));
    acc.element(i).addAssign(dB.element(i).mul(length(v)).mul(U.dt));
  })().compute(NN);

  // 5. thermal: how much leaves toward each of the eight neighbours (a share of the largest excess over the talus slope,
  //    split by excess), from bB
  const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]];
  const slide = Fn(() => {
    const x = ix(), z = iz(), i = instanceIndex, b = bB.element(i);
    const ex = dirs.map(([a, c]) => { const nx = x.add(a), nz = z.add(c), dist = l * Math.hypot(a, c); return select(inside(nx, nz), max(b.sub(bB.element(at(nx, nz))).sub(U.tanTalus.mul(dist)), 0.0), float(0)); });
    const sum = ex.reduce((t, e) => t.add(e), float(0)), most = ex.reduce((t, e) => max(t, e), float(0));
    const move = most.mul(0.5).mul(U.thermalRate), k = select(sum.greaterThan(1e-9), move.div(max(sum, 1e-9)), float(0));
    out1.element(i).assign(vec4(ex[0], ex[1], ex[2], ex[3]).mul(k));
    out2.element(i).assign(vec4(ex[4], ex[5], ex[6], ex[7]).mul(k));
  })().compute(NN);
  // 6. apply: what each neighbour sends here, minus what leaves
  const settle = Fn(() => {
    const x = ix(), z = iz(), i = instanceIndex;
    const o1 = out1.element(i), o2 = out2.element(i), leave = o1.x.add(o1.y).add(o1.z).add(o1.w).add(o2.x).add(o2.y).add(o2.z).add(o2.w);
    // neighbour at (x + a, z + c) sends toward (-a, -c): the direction index of (-a, -c) in dirs
    const comp = (k) => { const [a, c] = dirs[k], j = at(x.add(a), z.add(c)), back = dirs.findIndex(([p, q]) => p === -a && q === -c); const src = back < 4 ? out1.element(j) : out2.element(j); return select(inside(x.add(a), z.add(c)), src[['x', 'y', 'z', 'w'][back % 4]], float(0)); };
    const come = dirs.map((_, k) => comp(k)).reduce((t, e) => t.add(e), float(0));
    bA.element(i).assign(bB.element(i).sub(leave).add(come));
  })().compute(NN);

  const passes = [rainFlux, water, exchange, carry, evaporate, slide, settle];
  function step(dt, n = 1) { U.dt.value = dt; for (let k = 0; k < n; k++) renderer.compute(passes); }
  async function readback() {
    const get = async b => new Float32Array(await renderer.getArrayBufferAsync(b.value)).slice(0, NN);
    const [bed, water, sediment, discharge] = await Promise.all([get(bA), get(dA), get(sA), get(acc)]);
    return { bed, water, sediment, discharge };
  }
  return { NX, NZ, NN, dx: l, U, step, readback, buffers: { bed: bA, water: dA, sediment: sA } };
}
