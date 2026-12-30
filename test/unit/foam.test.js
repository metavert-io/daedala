// Sea foam (src/nodes/foam.js): the lace covers more as there is more foam, none with none; seen from far off it hands over
// to its own mean cover (so the surface keeps its brightness as it recedes); it rides downstream with the flow.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { Fn, instancedArray, instanceIndex, vec2, vec3, vec4, float, log, uniform } from 'three/tsl';
import { getGpu, closeGpu } from '../../src/host/gpu.js';
import { laceFoam, laceCoverJS, laceCopies, laceWarp, carriedBack, FRESH_HOLES, TORN_HOLES, foamLight, foamSheet, foamVariance } from '../../src/nodes/foam.js';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

test('the lace covers more as the foam grows: none with none, solid past about 1.3', () => {
  assert.equal(laceCoverJS(0), 0);
  let last = 0; for (let a = 0.02; a <= 2; a += 0.02) { const c = laceCoverJS(a); assert.ok(c >= last - 1e-12, `monotonic at ${a.toFixed(2)}`); last = c; }
  assert.ok(laceCoverJS(0.3) > 0.2 && laceCoverJS(0.3) < 0.7, `a little foam is lace (${laceCoverJS(0.3).toFixed(2)})`);
  assert.ok(laceCoverJS(1.4) > 0.85, `a lot is nearly solid (${laceCoverJS(1.4).toFixed(2)})`);
});

// the lace's cover at points (x, z), an amount, a footprint and a time, with a flow
async function cover(pts, { amount, footprint, time = 3.7, flow = null, holes = null }) {
  const n = pts.length / 2, inp = instancedArray(Float32Array.from(pts.flatMap((v, i) => (i % 2 ? [v, 0, 0] : [v]))), 'vec4'), out = instancedArray(n, 'float');
  const T = uniform(time);
  gpu.renderer.compute(Fn(() => { const p = inp.element(instanceIndex).xy; out.element(instanceIndex).assign(laceFoam({ p, flow: flow ? vec2(...flow) : null, time: T, amount: float(amount), footprint: float(footprint), holes }).cover); })().compute(n));
  return new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
}
const grid = (n, step, x0 = 0, z0 = 0) => { const a = []; for (let k = 0; k < n; k++) for (let i = 0; i < n; i++) a.push(x0 + i * step, z0 + k * step); return a; };
const mean = a => a.reduce((s, v) => s + v, 0) / a.length;

gpuTest('seen from far off the lace hands over to its own mean cover: the same brightness near and far', async () => {
  // (a 40 m square sampled every 1.7 cm: tens of thousands of cells of every width)
  const pts = grid(400, 0.0173);
  for (const amount of [0.15, 0.4, 0.8, 1.2]) {
    const near = mean(await cover(pts, { amount, footprint: 0.002 })), far = mean(await cover(pts, { amount, footprint: 2 }));
    assert.ok(Math.abs(near - far) < 0.06, `amount ${amount}: near ${near.toFixed(3)}, far ${far.toFixed(3)}`);
  }
});

gpuTest('with holes of many sizes (opt-in) the lace keeps the same mean cover near and far, carried or torn by the flow', async () => {
  const pts = grid(400, 0.0173);
  for (const amount of [0.15, 0.4, 0.8, 1.2]) {
    const near = mean(await cover(pts, { amount, footprint: 0.002, holes: {} })), far = mean(await cover(pts, { amount, footprint: 2, holes: {} }));
    assert.ok(Math.abs(near - far) < 0.06, `amount ${amount}: near ${near.toFixed(3)}, far ${far.toFixed(3)}`);
    // (carried by a flow, through its cycle; and with a strong strain, its copies folded and handed to their mean)
    for (const [time, strain] of [[0.6, 0], [1.9, 0], [3.1, 0], [1.9, 3]]) {
      const c = mean(await cover(pts, { amount, footprint: 0.002, holes: { strain: float(strain) }, flow: [1.3, 0.4], time }));
      assert.ok(Math.abs(c - far) < 0.06, `amount ${amount}, carried at ${time} s, strain ${strain}/s: ${c.toFixed(3)}, far ${far.toFixed(3)}`);
    }
  }
});

gpuTest('holes.share: a lace shared between three sides keeps the whole\'s mean cover', async () => {
  const pts = grid(400, 0.0173), far = 2, near = 0.002;
  for (const amount of [0.4, 0.8, 1.2]) for (const shares of [[1], [0.5, 0.5], [0.2, 0.3, 0.5]]) {
    let c = null; for (const [k, share] of shares.entries()) { const one = await cover(pts.map(v => v + 40 * k), { amount, footprint: near, holes: { share: float(share) }, flow: [1.3, 0.4], time: 0.6 + k }); c = c ? c.map((v, i) => v * one[i]) : one; }
    const want = mean(await cover(pts, { amount, footprint: far, holes: {} }));
    assert.ok(Math.abs(mean(c) - want) < 0.06, `amount ${amount}, shares ${shares}: ${mean(c).toFixed(3)}, the whole's ${want.toFixed(3)}`);
  }
});

// the lace with FRESH_HOLES at the points of an n x n grid, its two copies' places by carriedBack in the flow `u` (level: vec3 -> vec3)
async function freshCover(n, step, { amount, footprint, time, strain, shares = [1], u = () => vec3(1.3, 0, 0.4), film = false, kind = FRESH_HOLES }) {
  const out = instancedArray(n * n, 'float'), T = uniform(time), cycle = 0.45;
  gpu.renderer.compute(Fn(() => {
    const i = instanceIndex.toInt(), p = vec3(float(i.mod(n)).mul(step).add(3), 0, float(i.div(n)).mul(step).add(5)), at = laceCopies(T, cycle).map(c => carriedBack({ p, flow: u, age: c.age }));
    let c = float(1);
    shares.forEach((share, k) => { c = c.mul(laceFoam({ p: p.xz.add(170 * k), time: T, amount: float(amount), cycle, footprint: float(footprint), holes: { ...kind, ...(film ? { rim: null } : {}), strain: float(strain), share: float(share), places: at.map(q => q.xz.add(170 * k)) } }).cover); });
    out.element(i).assign(c);
  })().compute(n * n));
  return new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value)).slice();
}

gpuTest('FRESH_HOLES: the amount of foam is the lace\'s own within 5 %, through the cycle, torn, and laid from one side or three', async () => {
  // (160 m each way: some 9,000 cells of the larger size)
  for (const amount of [0.4, 0.8, 1.2, 1.6]) {
    const far = mean(await freshCover(500, 0.32, { amount, footprint: 30, time: 0.6, strain: 0 }));
    for (const [time, strain, shares, footprint] of [[0.02, 0, [1], 0.002], [0.13, 2, [1], 0.01], [0.225, 0, [1], 0.002], [0.13, 6, [0.2, 0.3, 0.5], 0.01], [0.3, 40, [0.5, 0.5], 0.01]]) {
      const c = mean(await freshCover(500, 0.32, { amount, footprint, time, strain, shares }));
      assert.ok(Math.abs(c / far - 1) < 0.05, `amount ${amount}, ${time} s, strain ${strain}/s, shares ${shares}: ${c.toFixed(3)}, far ${far.toFixed(3)}`);
    }
  }
});

gpuTest('TORN_HOLES: the cover is the amount of foam within 0.03, near and far, through the cycle, torn, and laid from three sides', async () => {
  for (const amount of [0.05, 0.1, 0.2, 0.4, 0.7]) for (const [time, strain, shares, footprint] of [[0.02, 0, [1], 0.002], [0.13, 2, [1], 0.01], [0.225, 0, [1], 0.002], [0.13, 6, [0.2, 0.3, 0.5], 0.01], [0.6, 0, [1], 30]]) {
    const c = mean(await freshCover(500, 0.32, { amount, footprint, time, strain, shares, kind: TORN_HOLES }));
    assert.ok(Math.abs(c - amount) < 0.03, `amount ${amount}, ${time} s, strain ${strain}/s, shares ${shares}, footprint ${footprint}: ${c.toFixed(3)}`);
  }
});

gpuTest('holes.places: in an even flow the same lace as the straight way back along it', async () => {
  const n = 200, a = await freshCover(n, 0.05, { amount: 0.8, footprint: 0.004, time: 0.13, strain: 0, film: true });
  const T = uniform(0.13), out = instancedArray(n * n, 'float'), { rim, ...holes } = FRESH_HOLES;
  gpu.renderer.compute(Fn(() => { const i = instanceIndex.toInt(), p = vec2(float(i.mod(n)).mul(0.05).add(3), float(i.div(n)).mul(0.05).add(5)); out.element(i).assign(laceFoam({ p, flow: vec2(1.3, 0.4), time: T, amount: float(0.8), cycle: 0.45, footprint: float(0.004), holes: { ...holes, strain: float(0) } }).cover); })().compute(n * n));
  const b = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
  const off = a.filter((v, i) => Math.abs(v - b[i]) > 0.02).length / a.length;
  assert.ok(off < 0.002, `${(100 * off).toFixed(2)} % of the places differ`);
  assert.ok(Math.min(...a) < 0.1 && Math.max(...a) > 0.95, 'open water and foam both there');
});

gpuTest('carriedBack: in a turning flow it comes back along the circle, where the straight way leaves it', async () => {
  // (2 rad/s for 0.45 s: 0.9 rad about the origin; the midpoint rule in 3 steps leaves (0.3)^3 / 6 a step, about 0.013 of the radius)
  const n = 16, out = instancedArray(n, 'vec4'), w = 2, age = 0.45;
  gpu.renderer.compute(Fn(() => { const r = float(instanceIndex).mul(0.3).add(0.5); out.element(instanceIndex).assign(vec4(carriedBack({ p: vec3(r, 1, 0), flow: q => vec3(q.z.negate(), 0, q.x).mul(w), age: float(age) }), 0)); })().compute(n));
  const o = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value)), th = w * age;
  for (let i = 0; i < n; i++) {
    const r = 0.5 + 0.3 * i, off = Math.hypot(o[4 * i] - r * Math.cos(th), o[4 * i + 2] + r * Math.sin(th)) / r;
    assert.ok(off < 0.015 && Math.abs(o[4 * i + 1] - 1) < 1e-6, `radius ${r.toFixed(1)}: off by ${off.toFixed(4)} of it`);
  }
  assert.ok(Math.hypot(1 - Math.cos(th), th - Math.sin(th)) > 0.3, 'the straight way back is far off');
});

gpuTest('holes.bend: at FRESH_HOLES\' the warp draws fewer than one place in 1,000 out over 10 to 1', async () => {
  const n = 500, out = instancedArray(n * n, 'vec4'), B = uniform(1), warp = laceWarp(), e = 0.002;
  const run = Fn(() => {
    const i = instanceIndex.toInt(), p = vec2(float(i.mod(n)).mul(0.0731).sub(18), float(i.div(n)).mul(0.0731).sub(18));
    const x = warp(p.add(vec2(e, 0))).sub(warp(p.sub(vec2(e, 0)))).div(2 * e).mul(B), z = warp(p.add(vec2(0, e))).sub(warp(p.sub(vec2(0, e)))).div(2 * e).mul(B);
    out.element(i).assign(vec4(x.x.add(1), z.x, x.y, z.y.add(1)));
  })().compute(n * n);
  const over = async bend => {
    B.value = bend; gpu.renderer.compute(run); const o = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value)); let k = 0;
    for (let i = 0; i < n * n; i++) { const [a, b, c, d] = o.subarray(4 * i, 4 * i + 4), s = a * a + b * b + c * c + d * d, det = Math.abs(a * d - b * c), r = Math.sqrt(Math.max(s * s / 4 - det * det, 0)), hi = Math.sqrt(s / 2 + r); if (hi * hi > 10 * det) k++; }
    return k / n / n;
  };
  const now = await over(FRESH_HOLES.bend), whole = await over(1);
  assert.ok(now < 0.001, `bend ${FRESH_HOLES.bend}: ${(100 * now).toFixed(3)} %`);
  assert.ok(whole > 0.03, `bend 1: ${(100 * whole).toFixed(1)} % (what it cures)`);
});

// the equivalent radii (m) of the connected open patches (cover under a half) on an n x n grid, those cut by its border left out
function openPatches(c, n, step) {
  const lab = new Int32Array(n * n).fill(-1), radii = [], stack = [];
  for (let s = 0; s < n * n; s++) {
    if (c[s] >= 0.5 || lab[s] >= 0) continue;
    let k = 0, cut = false; stack.push(s); lab[s] = s;
    while (stack.length) {
      const v = stack.pop(), x = v % n, z = (v / n) | 0; k++;
      if (x === 0 || z === 0 || x === n - 1 || z === n - 1) cut = true;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const X = x + dx, Z = z + dz, u = Z * n + X; if (X >= 0 && Z >= 0 && X < n && Z < n && c[u] < 0.5 && lab[u] < 0) { lab[u] = s; stack.push(u); } }
    }
    if (!cut) radii.push(Math.sqrt(k / Math.PI) * step);
  }
  return radii;
}

gpuTest('with holes the open water comes in many sizes; the net of one size does not', async () => {
  // (a 20 m square every 2.5 cm at amount 0.4: the patches counted in each doubling of radius from 3 to 48 cm)
  const n = 800, step = 0.025, pts = grid(n, step), bins = [0.03, 0.06, 0.12, 0.24, 0.48];
  const spread = radii => bins.slice(0, -1).map((r, i) => radii.filter(v => v >= r && v < bins[i + 1]).length / radii.length);
  const withHoles = spread(openPatches(await cover(pts, { amount: 0.4, footprint: 0.002, holes: {} }), n, step));
  const net = spread(openPatches(await cover(pts, { amount: 0.4, footprint: 0.002 }), n, step));
  const show = a => a.map(v => (v * 100).toFixed(1) + '%').join(' ');
  assert.ok(withHoles.every(v => v > 0.01), `with holes every doubling holds over 1% of the patches (${show(withHoles)})`);
  assert.ok(net.some(v => v < 0.01), `the net's patches are mostly of one size (${show(net)})`);
});

gpuTest('the lace rides downstream with the water', async () => {
  const flow = [0.8, 0.3], dt = 0.15, base = grid(80, 0.031, 2, 3), down = base.map((v, i) => v + (i % 2 ? flow[1] : flow[0]) * dt), up = base.map((v, i) => v - (i % 2 ? flow[1] : flow[0]) * dt);
  const a = await cover(base, { amount: 0.5, footprint: 0.002, time: 7.1, flow }), b = await cover(down, { amount: 0.5, footprint: 0.002, time: 7.1 + dt, flow }), c = await cover(up, { amount: 0.5, footprint: 0.002, time: 7.1 + dt, flow });
  const corr = (x, y) => { const mx = mean(x), my = mean(y); let sxy = 0, sx = 0, sy = 0; for (let i = 0; i < x.length; i++) { sxy += (x[i] - mx) * (y[i] - my); sx += (x[i] - mx) ** 2; sy += (y[i] - my) ** 2; } return sxy / Math.sqrt(sx * sy); };
  const cd = corr(a, b), cu = corr(a, c);
  assert.ok(cd > 0.6 && cd > cu + 0.2, `found downstream (${cd.toFixed(3)}) rather than upstream (${cu.toFixed(3)})`);
});

gpuTest('foam is lit as a scattering slab: thick foam reflects about its albedo of the light on it, thin foam far less', async () => {
  const out = instancedArray(2, 'vec4'), sun = vec4(0, 1, 0, 0).xyz, E = vec4(1, 1, 1, 0).xyz;
  gpu.renderer.compute(Fn(() => {
    const n = vec4(0, 1, 0, 0).xyz;
    const thick = foamLight({ normal: n, sunDir: sun, sunColor: E.mul(Math.PI), ambient: E.mul(0), thickness: float(5) });
    const thin = foamLight({ normal: n, sunDir: sun, sunColor: E.mul(Math.PI), ambient: E.mul(0), thickness: float(0.02) });
    out.element(0).assign(vec4(thick, 0)); out.element(1).assign(vec4(thin, 0));
  })().compute(1));
  const r = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
  assert.ok(Math.abs(r[0] - 0.85) < 0.01, `thick: ${r[0].toFixed(3)} of the light (albedo 0.85)`);
  assert.ok(r[4] < 0.1, `thin: ${r[4].toFixed(3)}`);
});
gpuTest('foam under a sky given by the way a facet faces: the even sky so given is the even sky, and one bright on one side lights the facet that faces it', async () => {
  const out = instancedArray(8, 'vec4'), sun = vec4(0, 1, 0, 0).xyz, E = vec4(1, 1, 1, 0).xyz, N = [[0, 1, 0], [1, 0, 0], [0.6, 0.8, 0], [-3, 4, 0]].map(n => vec4(...n, 0).xyz);
  gpu.renderer.compute(Fn(() => { N.forEach((n, i) => {
    const lit = ambient => foamLight({ normal: n, sunDir: sun, sunColor: E.mul(0.5), ambient, thickness: float(5) }); out.element(i).assign(vec4(lit(E.mul(Math.PI)).sub(lit(m => E.mul(Math.PI).mul(m.y.mul(0.5).add(0.5)))), 0)); out.element(4 + i).assign(vec4(foamLight({ normal: n, sunDir: sun, sunColor: E.mul(0), ambient: m => E.mul(Math.PI).mul(m.x.max(0)), thickness: float(5) }), 0));
  }); })().compute(1));
  const r = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value)); [0, 1, 2, 3].forEach(i => assert.ok(Math.abs(r[i * 4]) < 1e-6, `facet ${i}: off by ${r[i * 4]}`));
  [0, 1, 0.6, 0].forEach((want, i) => assert.ok(Math.abs(r[16 + i * 4] - 0.85 * want) < 1e-3, `facet ${i}: ${r[16 + i * 4].toFixed(3)} for ${(0.85 * want).toFixed(3)}`));
});
gpuTest("foam under the sky alone: a facet tilted from level takes (1 + n_y) / 2 of a level one's light (a sky of even radiance)", async () => {
  const out = instancedArray(3, 'vec4'), sun = vec4(0, 1, 0, 0).xyz, E = vec4(1, 1, 1, 0).xyz;
  gpu.renderer.compute(Fn(() => {
    const lit = n => foamLight({ normal: n, sunDir: sun, sunColor: E.mul(0), ambient: E.mul(Math.PI), thickness: float(5) });
    out.element(0).assign(vec4(lit(vec4(0, 1, 0, 0).xyz), 0)); out.element(1).assign(vec4(lit(vec4(1, 0, 0, 0).xyz), 0)); out.element(2).assign(vec4(lit(vec4(0, -1, 0, 0).xyz), 0));
  })().compute(1));
  const r = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
  assert.ok(Math.abs(r[0] - 0.85) < 0.01, `level: ${r[0].toFixed(3)} (the albedo of the sky's light)`);
  assert.ok(Math.abs(r[4] / r[0] - 0.5) < 0.01, `upright: ${(r[4] / r[0]).toFixed(3)} of level`);
  assert.ok(r[8] < 1e-4, `facing down: ${r[8].toExponential(1)}`);
});

test('foamVariance: each halving of the size holds 0.63 of the one before, and with what is above them they add up to the whole', () => {
  const v = foamVariance([0.6, 0.3, 0.15, 0.075], 0.9, 1.2);
  for (let k = 1; k < 4; k++) assert.ok(Math.abs(v[k] / v[k - 1] - Math.pow(0.5, 2 / 3)) < 1e-9, `size ${k}: ${v[k] / v[k - 1]}`);
  assert.ok(Math.abs(v.reduce((a, b) => a + b, 0) + 0.9 * Math.pow(0.075 / 1.2, 2 / 3) - 0.9) < 1e-9);
});

gpuTest('foamSheet: its thickness is 1 on average at any moment of the cycle and laid from any side, spreads as asked, and its slope is the slope of what it draws', async () => {
  const N = 220, sizes = [0.6, 0.3], variance = foamVariance(sizes, 0.9, 1.2), T = uniform(0), S = uniform(new (await import('three/webgpu')).Vector3());
  const at = i => vec3(float(i.mod(N)).mul(0.173), float(i.div(N)).mul(0.131), float(i.div(N)).mul(0.211).add(3));
  const e = 0.002, out = instancedArray(N * N, 'vec4'), dif = instancedArray(N * N, 'vec4');
  const sheet = p => foamSheet({ p, share: S, flow: vec3(3, -1, 2), time: T, footprint: float(0.001), sizes, variance });
  const run = Fn(() => {
    const p = at(instanceIndex.toInt()), F = sheet(p), L = q => log(sheet(q).thickness);
    out.element(instanceIndex).assign(vec4(F.slope, F.thickness));
    dif.element(instanceIndex).assign(vec4(L(p.add(vec3(e, 0, 0))).sub(L(p.sub(vec3(e, 0, 0)))), L(p.add(vec3(0, e, 0))).sub(L(p.sub(vec3(0, e, 0)))), L(p.add(vec3(0, 0, e))).sub(L(p.sub(vec3(0, 0, e)))), 0).div(2 * e));
  })().compute(N * N);
  for (const [t, share] of [[0.01, [0, 1, 0]], [0.1, [0, 1, 0]], [0.1, [1, 0, 0]], [0.2, [0.4, 0.4, 0.2]]]) {
    T.value = t; S.value.set(...share); gpu.renderer.compute(run);
    const o = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value)).slice(), d = new Float32Array(await gpu.renderer.getArrayBufferAsync(dif.value)).slice();
    let m = 0, l = 0, l2 = 0, n = N * N, err = 0, tot = 0;
    for (let i = 0; i < n; i++) { const v = o[i * 4 + 3], q = Math.log(v); m += v; l += q; l2 += q * q; for (let c = 0; c < 3; c++) { err += (o[i * 4 + c] - d[i * 4 + c]) ** 2; tot += d[i * 4 + c] ** 2; } }
    m /= n; const sd = l2 / n - (l / n) ** 2, want = variance[0] + variance[1];
    assert.ok(Math.abs(m - 1) < 0.06, `t ${t}, ${share}: mean ${m.toFixed(3)}`);
    assert.ok(Math.abs(sd / want - 1) < 0.15, `t ${t}, ${share}: variance ${sd.toFixed(3)} for ${want.toFixed(3)}`);
    assert.ok(Math.sqrt(err / tot) < 0.05, `t ${t}, ${share}: slope off by ${(100 * Math.sqrt(err / tot)).toFixed(1)} %`);
  }
});

gpuTest('holes.share: a side with no share leaves water without foam as it is, a side with all of it draws none; both are numbers', async () => {
  const pts = grid(60, 0.031);
  for (const footprint of [0.002, 2]) {
    const none = await cover(pts, { amount: 0, footprint, holes: { ...FRESH_HOLES, share: float(0) } }), all = await cover(pts, { amount: 0, footprint, holes: { ...FRESH_HOLES, share: float(1) } });
    assert.ok(none.every(v => v === 1), `no share: ${Math.min(...none)} to ${Math.max(...none)}`); assert.ok(all.every(v => v >= 0 && v < 1e-3), `all of it: ${Math.max(...all)}`);
  }
});

test('no edge of the lace is a smoothstep between two equal edges, and no power of nought is asked for: by the shader\'s own text', async () => {
  // (what a card makes of either is its own affair: many give a number, WGSL promises none)
  const src = await (await import('node:fs/promises')).readFile(new URL('../../src/nodes/foam.js', import.meta.url), 'utf8');
  assert.match(src, /pow\(max\(some, 1e-6\), node\(hz\.share\)\)/); assert.match(src, /smoothstep\(rad\.sub\(max\(half, 1e-6\)\), rad\.add\(max\(half, 1e-6\)\), f1\)/); assert.match(src, /hz\.rim === null && hz\.film > 0 \?/);
});

gpuTest('holes with a rim of no breadth: numbers all of them, and the cover of a rim as thin as can be', async () => {
  const pts = grid(100, 0.0173), law = [0.08, 0.215];
  for (const [bare, thin] of [[{ film: 0, law }, { film: 1e-3, law }], [{ ...FRESH_HOLES, rim: 0 }, { ...FRESH_HOLES, rim: 0.01 }]]) {
    const a = await cover(pts, { amount: 0.5, footprint: 0.002, holes: bare }), b = await cover(pts, { amount: 0.5, footprint: 0.002, holes: thin });
    assert.ok(a.every(Number.isFinite)); assert.ok(Math.abs(mean(a) - mean(b)) < 2e-3, `${mean(a)} against ${mean(b)}`);
  }
});
