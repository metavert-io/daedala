// fragmentLook (daedala/nodes/fragments): the broken faces of a cracked solid, sampled on the GPU.
// - Oak's end grain is darker than its side grain and shows its pores and rays; torn side grain stands in ridges along it.
// - Porcelain shows its glaze's thickness where a break crosses it: a glassy band near the skin, the white body below.
// - Ice is white and opaque where the blow crushed it, clear away from it; its breaks clear too, frosted in patches and
//   white along their edges.
// - Concrete's break shows the air voids in it: a few per cent of it dark pits; its cast face its bugholes, under one per
//   cent of it.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu, closeGpu } from '../../src/host/gpu.js';
import { fragmentLook } from '../../src/nodes/fragments.js';
import { SOLIDS } from '../../src/solvers/mpm-solid-materials.js';
import * as THREE from 'three/webgpu';
import { Fn, instancedArray, instanceIndex, vec3, vec4, float } from 'three/tsl';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

// samples: X (3), normal (3), crack, depth -> (luminance, roughness, bump, opacity or how clear (transmission) or 1)
async function sample(look, pts, o = {}) {
  const n = pts.length / 8, at = instancedArray(Float32Array.from(pts), 'vec4'), out = instancedArray(n, 'vec4');
  const pass = Fn(() => {
    const a = at.element(instanceIndex.mul(2)), b = at.element(instanceIndex.mul(2).add(1));
    const s = fragmentLook(look, a.xyz, b.xyz, a.w, { ...o, depth: o.depth ? b.w : null });
    out.element(instanceIndex).assign(vec4(s.color.dot(vec3(0.2126, 0.7152, 0.0722)), s.rough, s.bump ?? float(0), s.opacity ?? s.clear ?? float(1)));
  })().compute(n);
  gpu.renderer.compute(pass);
  return new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
}
const col = (r, k) => Array.from({ length: r.length / 4 }, (_, i) => r[i * 4 + k]);
const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
const median = a => [...a].sort((x, y) => x - y)[a.length >> 1];
// a square of N x N samples, side L, on the plane through c spanned by u and v, normal n
const square = (c, u, v, n, L, N, crack, depth = 0) => { const p = []; for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) { const s = (i / (N - 1) - 0.5) * L, t = (j / (N - 1) - 0.5) * L; p.push(c[0] + u[0] * s + v[0] * t, c[1] + u[1] * s + v[1] * t, c[2] + u[2] * s + v[2] * t, crack, ...n, depth); } return p; };

// (oak is honey to mid-brown, pine pale and yellow: oak's colours at most half pine's luminance and redder by half again,
// red over blue; a tint as light as pine's read as pine)
test('oak: its colours a honey to mid-brown, darker and warmer than pine', () => {
  const Y = c => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2], warm = c => c[0] / c[2];
  const oak = SOLIDS.oak.look, pine = SOLIDS.pine.look;
  for (const k of ['light', 'dark']) {
    assert.ok(Y(oak[k]) <= 0.5 * Y(pine[k]), `oak's ${k} luminance ${Y(oak[k]).toFixed(3)} against pine's ${Y(pine[k]).toFixed(3)}`);
    assert.ok(warm(oak[k]) >= 1.5 * warm(pine[k]), `oak's ${k} red over blue ${warm(oak[k]).toFixed(2)} against pine's ${warm(pine[k]).toFixed(2)}`);
  }
});

gpuTest('oak: end grain darker than side grain, with pores and rays; torn side grain in ridges along it', async () => {
  const oak = SOLIDS.oak.look, o = { grainAxis: [1, 0, 0] };
  const end = await sample(oak, square([0, 0.01, 0.005], [0, 1, 0], [0, 0, 1], [1, 0, 0], 0.03, 64, 0), o);
  const side = await sample(oak, square([0, 0.01, 0.02], [1, 0, 0], [0, 1, 0], [0, 0, 1], 0.03, 64, 0), o);
  const le = col(end, 0), ls = col(side, 0);
  assert.ok(mean(le) < 0.9 * mean(ls), `end grain ${mean(le).toFixed(3)} against side grain ${mean(ls).toFixed(3)}`);
  // (pores: spots much darker than the same end without them; rays: lines lighter than the same end without them)
  const pts = square([0, 0.01, 0.005], [0, 1, 0], [0, 0, 1], [1, 0, 0], 0.03, 64, 0);
  const noPores = col(await sample({ ...oak, pores: 0 }, pts, o), 0), noRays = col(await sample({ ...oak, rays: 0 }, pts, o), 0);
  const dark = le.filter((x, i) => x < 0.6 * noPores[i]).length / le.length, pale = le.filter((x, i) => x > 1.1 * noRays[i]).length / le.length;
  assert.ok(dark > 0.01 && dark < 0.3, `${(dark * 100).toFixed(1)}% of the end grain is pores`);
  assert.ok(pale > 0.01 && pale < 0.3, `${(pale * 100).toFixed(1)}% of the end grain is rays`);
  // torn: the relief changes far more across the grain (y) than along it (x), a tenth of a millimetre apart, on a split
  // face that runs along the grain (normal z)
  const N = 200, along = [], across = [];
  for (let i = 0; i < N; i++) { along.push(i * 1e-4, 0.004, 0.02, 1, 0, 0, 1, 0); across.push(0.004, i * 1e-4, 0.02, 1, 0, 0, 1, 0); }
  const bA = col(await sample(oak, along, o), 2), bC = col(await sample(oak, across, o), 2);
  const vary = b => mean(b.slice(1).map((x, i) => Math.abs(x - b[i])));
  assert.ok(vary(bC) > 4 * vary(bA), `relief across the grain varies ${(vary(bC) * 1e6).toFixed(2)} um a step, along it ${(vary(bA) * 1e6).toFixed(2)}`);
});

gpuTest('porcelain: the glaze band where a break crosses it, the white body below', async () => {
  const look = SOLIDS.ceramic.look, G = look.glazeDepth;
  assert.ok(G > 0.0001 && G < 0.0006, `glaze ${G} m`);
  const pts = []; for (const dep of [G * 0.3, G * 0.6, 0.002, 0.004]) pts.push(0.001, 0.002, 0.003, 1, 1, 0, 0, dep);
  const r = await sample(look, pts, { depth: true }), rough = col(r, 1), lum = col(r, 0);
  assert.ok(rough[0] < 0.2 && rough[1] < 0.2, `in the glaze: roughness ${rough[0].toFixed(2)}, ${rough[1].toFixed(2)}`);
  assert.ok(rough[2] > 0.4 && rough[3] > 0.4, `in the body: roughness ${rough[2].toFixed(2)}, ${rough[3].toFixed(2)}`);
  assert.ok(lum[2] > 0.65, `the body is white: ${lum[2].toFixed(2)}`);
  assert.ok(Math.abs(lum[0] - lum[2]) > 0.03, `the glaze's band shows against the body: ${lum[0].toFixed(3)} against ${lum[2].toFixed(3)}`);
});

gpuTest('ice: white and opaque where the blow crushed it, clear away from it', async () => {
  const look = SOLIDS.ice.look, at = [0.01, 0.02, 0.0], crush = { at, radius: 0.03, show: 1 };
  // (at the impact point on a face the break opened, on its skin there, and on its skin 10 cm away)
  const pts = [...at, 1, 1, 0, 0, 0, ...at, 0, 1, 0, 0, 0, at[0], at[1] + 0.1, at[2], 0, 1, 0, 0, 0];
  // drawn (by transmission): how clear it is
  const d = col(await sample(look, pts, { crush }), 3);
  assert.ok(d[0] < 0.1 && d[1] < 0.1, `crushed: transmission ${d[0].toFixed(2)}, ${d[1].toFixed(2)}`);
  assert.ok(d[2] > 0.9, `away from it: transmission ${d[2].toFixed(2)}`);
  // photographed look (drawn see-through): white and opaque against clear
  const r = await sample(look, pts, { crush, maps: {} }), lum = col(r, 0), op = col(r, 3);
  assert.ok(lum[0] > 0.8 && op[0] > 0.9, `crushed: ${lum[0].toFixed(2)}, opacity ${op[0].toFixed(2)}`);
  assert.ok(lum[1] > lum[2] + 0.3 && op[2] < 0.6, `its skin crushed ${lum[1].toFixed(2)} against clear ${lum[2].toFixed(2)} (opacity ${op[2].toFixed(2)})`);
  // (before the blow lands its skin stays clear there: show 0; a face the break opens there is crushed all the same)
  const r0 = await sample(look, pts, { crush: { ...crush, show: 0 }, maps: {} }), l0 = col(r0, 0);
  assert.ok(l0[1] < 0.5, `its skin before the blow: ${l0[1].toFixed(2)}`);
  assert.ok(l0[0] > 0.8, `a face the break opens there: ${l0[0].toFixed(2)}`);
});

// (a break away from the blow, drawn see-through: clear enough to show the body behind it, frosted in patches; white along
// its edge, where the crack attribute runs from skin to break (crack 0.5); a break drawn white all over read as snow)
gpuTest('ice: a break away from the blow is clear, frosted in patches, white along its edge', async () => {
  const look = SOLIDS.ice.look, crush = { at: [0.01, 0.02, 0.0], radius: 0.03, show: 1 };
  const face = col(await sample(look, square([0.01, 0.12, 0], [1, 0, 0], [0, 0, 1], [0, 1, 0], 0.03, 64, 1), { crush, maps: {} }), 3);
  const milky = face.filter(x => x > 0.5).length / face.length;
  assert.ok(median(face) < 0.5, `a break's opacity ${median(face).toFixed(2)}`);
  assert.ok(milky > 0.01 && milky < 0.5, `${(milky * 100).toFixed(1)}% of it frosted`);
  const edge = col(await sample(look, [0.01, 0.12, 0, 0.5, 0, 1, 0, 0], { crush, maps: {} }), 3);
  assert.ok(edge[0] > 0.85, `its edge: opacity ${edge[0].toFixed(2)}`);
});

gpuTest('concrete: its break shows the air voids in it', async () => {
  const look = SOLIDS.concrete.look;
  const r = await sample(look, square([0.003, 0.004, 0.005], [0, 1, 0], [0, 0, 1], [1, 0, 0], 0.06, 160, 1));
  const lum = col(r, 0), m = median(lum), pits = lum.filter(x => x < 0.35 * m).length / lum.length;
  assert.ok(pits > 0.01 && pits < 0.12, `${(pits * 100).toFixed(1)}% of the break is voids`);
  assert.ok(m > 0.38, `the fresh break is pale: ${m.toFixed(2)}`);
  const cast = col(await sample(look, square([0.003, 0.004, 0.005], [0, 1, 0], [0, 0, 1], [1, 0, 0], 0.06, 40, 0)), 0);
  assert.ok(m > 1.1 * median(cast), `break ${m.toFixed(2)} against its cast face ${median(cast).toFixed(2)}`);
});

// (the air trapped against the mould: pits on the cast face, gathered in patches, a quarter of a per cent of it dark; a
// face with none read as foam)
gpuTest('concrete: its cast face shows bugholes, under one per cent of it', async () => {
  const lum = col(await sample(SOLIDS.concrete.look, square([0.003, 0.004, 0.005], [0, 1, 0], [0, 0, 1], [1, 0, 0], 0.4, 500, 0)), 0);
  const m = median(lum), pits = lum.filter(x => x < 0.35 * m).length / lum.length;
  assert.ok(pits > 0.002 && pits < 0.01, `${(pits * 100).toFixed(2)}% of the cast face is bugholes`);
});

// (a photographed set laid with contrast 0.5: half its departures from its mean colour, about the same mean; a checker of
// two greys, 0.2 and 0.6 linear, its mean 0.4)
gpuTest('a laid photograph keeps the share of its contrast it is given, about its mean', async () => {
  const N = 8, d = new Uint8Array(N * N * 4);
  for (let i = 0; i < N * N; i++) { const v = ((i % N) + Math.floor(i / N)) % 2 ? 153 : 51; d.set([v, v, v, 255], i * 4); }
  const tex = new THREE.DataTexture(d, N, N, THREE.RGBAFormat, THREE.UnsignedByteType); tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.needsUpdate = true;
  const look = { ...SOLIDS.concrete.look, kind: 'clay' };
  const lay = contrast => ({ maps: { outer: { set: { map: tex }, scale: 0.08, tint: [0.4, 0.4, 0.4], mean: [0.4, 0.4, 0.4], chroma: 1, contrast } } });
  const pts = square([0.003, 0.004, 0.005], [0, 1, 0], [0, 0, 1], [1, 0, 0], 0.16, 64, 0);
  const sd = a => { const m = mean(a); return Math.sqrt(mean(a.map(x => (x - m) ** 2))); };
  const full = col(await sample(look, pts, lay(1)), 0), half = col(await sample(look, pts, lay(0.5)), 0);
  assert.ok(Math.abs(sd(half) / sd(full) - 0.5) < 0.05, `contrast 0.5 keeps ${(sd(half) / sd(full)).toFixed(3)} of it`);
  assert.ok(Math.abs(mean(half) / mean(full) - 1) < 0.03, `its mean ${mean(half).toFixed(3)} against ${mean(full).toFixed(3)}`);
});
