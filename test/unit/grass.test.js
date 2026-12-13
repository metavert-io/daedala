// Grass (src/nodes/grass.js): clumps stand on a lattice fixed in the world (moving the camera moves none of them), as many
// as the density asks, rooted on the ground, none past the last ring, shrinking into the ground at its edge; the GPU's
// lattice is the CPU twin's.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/webgpu';
import { float, sin, vec3 } from 'three/tsl';
import { getGpu, closeGpu } from '../../src/host/gpu.js';
import { createGrass, clumpSites } from '../../src/nodes/grass.js';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

const rings = [{ to: 6, spacing: 0.3 }, { to: 16, spacing: 0.8 }];
const ground = xz => sin(xz.x.mul(0.3)).mul(2).add(xz.y.mul(0.05));
const cam = (x, z) => ({ position: new THREE.Vector3(x, 10, z) });
const live = (a, cx, cz, r) => { const out = []; for (let j = 0; j < a.length; j += 4) if (a[j + 3] > 0 && Math.hypot(a[j] - cx, a[j + 2] - cz) < r) out.push([a[j], a[j + 1], a[j + 2], a[j + 3]]); return out; };

test('the CPU twin: a site keeps its place whichever camera draws it', () => {
  const a = clumpSites(rings[0], 0.0, 0.0, 7), b = clumpSites(rings[0], 1.37, -0.66, 7), key = s => `${s.i},${s.k}`;
  const m = new Map(a.map(s => [key(s), s])); let shared = 0;
  for (const s of b) { const o = m.get(key(s)); if (!o) continue; shared++; assert.equal(o.x, s.x); assert.equal(o.z, s.z); assert.equal(o.keep, s.keep); }
  assert.ok(shared > 0.8 * a.length, `most sites shared (${shared} of ${a.length})`);
});

gpuTest('clumps are fixed in the world, as dense as asked, rooted on the ground, and end at the last ring', async () => {
  const g = createGrass(gpu.renderer, { ground, density: () => float(0.4), color: () => vec3(0.2, 0.4, 0.1), height: () => float(0.5), rings, seed: 7 });
  g.update(cam(0.2, 0.1), true);
  const a0 = await g.read(0), a1 = await g.read(1);
  // as dense as asked: in the inner ring's middle, about 40 % of sites
  const G0 = Math.ceil(2 * rings[0].to / rings[0].spacing) + 2, inner = live(a0, 0.2, 0.1, 4);
  const sites = Math.PI * 16 / (0.3 * 0.3), share = inner.length / sites;
  assert.ok(share > 0.33 && share < 0.47, `density: ${(share * 100).toFixed(1)} % of sites (asked 40 %)`);
  // rooted: each clump's y is the ground at its x, z
  for (const c of inner.slice(0, 200)) { const want = Math.sin(c[0] * 0.3) * 2 + c[2] * 0.05; assert.ok(Math.abs(c[1] - want) < 1e-3, `rooted (${c[1]} vs ${want})`); }
  // the GPU's sites are the CPU twin's
  const cpu = new Set(clumpSites(rings[0], 0.2, 0.1, 7).filter(s => s.keep < 0.4).map(s => `${s.x.toFixed(3)},${s.z.toFixed(3)}`));
  let found = 0; for (const c of inner) if (cpu.has(`${c[0].toFixed(3)},${c[2].toFixed(3)}`)) found++;
  assert.ok(found > 0.97 * inner.length, `GPU sites are the CPU's (${found} of ${inner.length})`);
  // none past the last ring; shrinking toward its edge
  let beyond = 0, edgeH = [], midH = [];
  for (let j = 0; j < a1.length; j += 4) { if (a1[j + 3] <= 0) continue; const d = Math.hypot(a1[j] - 0.2, a1[j + 2] - 0.1); if (d > rings[1].to) beyond++; if (d > 14.5) edgeH.push(a1[j + 3]); if (d > 8 && d < 10) midH.push(a1[j + 3]); }
  assert.equal(beyond, 0, 'no clump past the last ring');
  const mean = x => x.reduce((s, v) => s + v, 0) / x.length;
  assert.ok(mean(edgeH) < 0.5 * mean(midH), `shrinking at the edge (${mean(edgeH).toFixed(3)} vs ${mean(midH).toFixed(3)})`);
  // fixed in the world: after the camera moves a little, the clumps near it are the same clumps
  g.update(cam(1.9, -0.8), true);
  const b0 = await g.read(0), A = live(a0, 1, -0.3, 3).map(c => `${c[0].toFixed(3)},${c[2].toFixed(3)}`).sort(), B = live(b0, 1, -0.3, 3).map(c => `${c[0].toFixed(3)},${c[2].toFixed(3)}`).sort();
  assert.deepEqual(B, A, 'the same clumps in the same places');
});
