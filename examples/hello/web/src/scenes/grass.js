// Grass for the hello scene, made by the page (not the scene): a few hundred thousand blades stood on the scene's ground. Each
// blade's root takes its height and colour from the ground's glTF (the bake's grid of points: heights and Cd), so the grass
// follows the hills and is drier where the ground is; none in the pond, thinning over its muddy shore, none under the
// boulders (from the rocks' glTF: each boulder's _COPYNUM groups its points). Blades are instanced strips bent by the wind
// in TSL, lit through from behind when the sun is low.
import * as THREE from 'three/webgpu';
import { Fn, float, vec3, step, abs, attribute, positionGeometry, cameraPosition, positionWorld, normalize, dot, max, pow, sin, cos, mix, smoothstep, transformNormalToView, mx_noise_float, uniform } from 'three/tsl';

const SEG = 4;       // segments up a blade

// The ground's grid: heights and colours at its points, read back from the glTF (point (c, r) at x = -h + c d, z = -h + r d)
function groundGrid(geo, half) {
  const P = geo.attributes.position.array, C = geo.attributes.color?.array, n = P.length / 3, N = Math.round(Math.sqrt(n)), d = 2 * half / (N - 1);
  const H = new Float32Array(N * N), Cd = new Float32Array(N * N * 3);
  for (let i = 0; i < n; i++) {
    const c = Math.round((P[i * 3] + half) / d), r = Math.round((P[i * 3 + 2] + half) / d), k = r * N + c;
    H[k] = P[i * 3 + 1]; if (C) for (let j = 0; j < 3; j++) Cd[k * 3 + j] = C[i * (geo.attributes.color.itemSize) + j];
  }
  const at = (x, z, out) => {
    const fx = Math.min(N - 1.001, Math.max(0, (x + half) / d)), fz = Math.min(N - 1.001, Math.max(0, (z + half) / d)), c = Math.floor(fx), r = Math.floor(fz), u = fx - c, v = fz - r;
    const w = [(1 - u) * (1 - v), u * (1 - v), (1 - u) * v, u * v], ks = [r * N + c, r * N + c + 1, (r + 1) * N + c, (r + 1) * N + c + 1];
    let h = 0; out.fill(0);
    for (let j = 0; j < 4; j++) { h += H[ks[j]] * w[j]; for (let q = 0; q < 3; q++) out[q] += Cd[ks[j] * 3 + q] * w[j]; }
    return h;
  };
  return { at };
}

// boulders as discs on the ground (centre, reach), from the rocks' points grouped by copy
function rockDiscs(geo) {
  const P = geo.attributes.position.array, id = geo.attributes._copynum?.array, m = new Map();
  if (!id) return [];
  for (let i = 0; i < id.length; i++) { const k = id[i]; let e = m.get(k); if (!e) m.set(k, e = { x: 0, z: 0, n: 0, pts: [] }); e.x += P[i * 3]; e.z += P[i * 3 + 2]; e.n++; e.pts.push(i); }
  return [...m.values()].map(e => {
    const x = e.x / e.n, z = e.z / e.n; let r = 0;
    for (const i of e.pts) r = Math.max(r, Math.hypot(P[i * 3] - x, P[i * 3 + 2] - z));
    return { x, z, r };
  });
}

export function createGrass({ ground, rocks, vine, half, reach = half + 8, pond, time, sun, sunColor, perMetre = 420 }) {
  const grid = groundGrid(ground.geometry, half), discs = rockDiscs(rocks.geometry);
  // where the vine lies (its points in 8 cm cells): it has pressed the grass flat there
  const V = vine.geometry.attributes.position.array, cell = 0.08, flat = new Set();
  for (let i = 0; i < V.length; i += 3) flat.add(Math.floor(V[i] / cell) * 100003 + Math.floor(V[i + 2] / cell));
  // roots on a jittered grid, kept or not by where they fall
  // (out past the scene's ground, over the meadow to `reach`, thinner and shorter: the grass fades into it)
  const pitch = 1 / Math.sqrt(perMetre), cols = Math.floor(2 * reach / pitch), A = [], B = [], col = [0, 0, 0];
  let seed = 7; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let r = 0; r < cols; r++) for (let c = 0; c < cols; c++) {
    const x = -reach + (c + rnd()) * pitch, z = -reach + (r + rnd()) * pitch, out = Math.max(Math.abs(x), Math.abs(z)) - half;
    const far = Math.min(1, Math.max(0, out / (reach - half)));
    if (rnd() > 1 - 0.9 * Math.pow(far, 0.6)) continue;
    const pr = Math.hypot(x - pond.x, z - pond.z) / pond.radius;
    const keep = Math.min(1, Math.max(0, (pr - 1.02) / 0.4)) * (0.35 + 0.65 * Math.min(1, Math.max(0, (pr - 1.25) / 0.3)));
    if (rnd() > keep) continue;
    if (discs.some(d => Math.hypot(x - d.x, z - d.z) < d.r * 0.92)) continue;
    if (flat.has(Math.floor(x / cell) * 100003 + Math.floor(z / cell))) continue;
    const yg = grid.at(x, z, col), y = out > 0 ? -0.03 : yg;               // (outside: the border's colour, varied)
    if (out > 0) { const k = 0.8 + 0.4 * rnd(); col[0] *= k; col[1] *= k; col[2] *= k; }
    const edge = 1 - 0.5 * far;
    const tall = (0.07 + rnd() * 0.1 + (rnd() < 0.04 ? 0.12 : 0)) * (0.55 + 0.45 * edge) * (0.6 + 0.4 * Math.min(1, (pr - 1) / 0.6));
    const flower = rnd() < 0.011 * edge && pr > 1.4;                       // a few flowers on longer stalks (a negative height)
    A.push(x, y - 0.01, z, rnd()); B.push(col[0], col[1], col[2], flower ? -(tall + 0.07) : tall);
  }
  const count = A.length / 4;
  // one blade: SEG + 1 levels, two points a level but one at the tip; x = side (-1, 0, 1), y = height up it (0..1)
  const pos = [], idx = [];
  for (let s = 0; s < SEG; s++) pos.push(-1, s / SEG, 0, 1, s / SEG, 0);
  pos.push(0, 1, 0);
  for (let s = 0; s < SEG - 1; s++) { const a = s * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  idx.push((SEG - 1) * 2, (SEG - 1) * 2 + 1, SEG * 2);
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setIndex(idx);
  geo.setAttribute('iA', new THREE.InstancedBufferAttribute(new Float32Array(A), 4));
  geo.setAttribute('iB', new THREE.InstancedBufferAttribute(new Float32Array(B), 4));
  geo.instanceCount = count;
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), reach * 1.5);

  const wind = uniform(1), ia = attribute('iA', 'vec4'), ib = attribute('iB', 'vec4');
  const m = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide, roughness: 0.78, metalness: 0 });
  const t = positionGeometry.y, side = positionGeometry.x, yaw = ia.w.mul(6.2832), h = abs(ib.w), flower = step(ib.w, 0);
  const face = vec3(cos(yaw), 0, sin(yaw)), across = vec3(sin(yaw).negate(), 0, cos(yaw));
  // the wind: a gust pattern drifting across the field, plus each blade's own flutter; the blade leans and bows with it
  const gust = mx_noise_float(vec3(ia.x.mul(0.25).sub(time.mul(0.9)), ia.z.mul(0.25), time.mul(0.15))).mul(0.5).add(0.5);
  const lean = ia.w.mul(17.3).fract().mul(0.25).add(0.08).add(gust.mul(0.32).add(sin(time.mul(3.1).add(ia.w.mul(40))).mul(0.05)).mul(wind));
  const bow = t.mul(t), dirW = normalize(vec3(0.8, 0, 0.6).add(face.mul(0.5)));
  const p = Fn(() => {
    const up = h.mul(t).mul(float(1).sub(lean.mul(lean).mul(bow).mul(0.45)));
    return ia.xyz.add(vec3(0, up, 0)).add(dirW.mul(lean.mul(h).mul(bow))).add(across.mul(side.mul(float(0.006).mul(float(1).sub(pow(t, 1.4)).add(flower.mul(smoothstep(0.55, 0.75, t)).mul(2.2)))).mul(h.mul(3).min(1.4))));
  })();
  m.positionNode = p;
  // lit like a blade a little rounded across; darker at the root (shade in the sward), paler toward the tip
  m.normalNode = transformNormalToView(normalize(vec3(0, 1, 0).mul(0.55).add(face.mul(side.mul(0.35).add(0.45)))));
  const base = ib.xyz.mul(1.25);
  const albedo = base.mul(mix(float(0.42), float(1.15), t)).add(vec3(0.03, 0.025, 0).mul(t.mul(t)));
  const head = flower.mul(smoothstep(0.62, 0.74, t)), petal = mix(vec3(0.9, 0.86, 0.7), vec3(0.95, 0.7, 0.08), step(0.5, ia.w.mul(13.7).fract()));
  m.colorNode = mix(albedo, petal, head);
  // light through the blade when the sun is behind it
  const v = normalize(positionWorld.sub(cameraPosition)), through = pow(max(dot(v, normalize(sun)), 0), 6).mul(t).mul(1.3);
  m.emissiveNode = mix(albedo, petal.mul(0.3), head).mul(sunColor).mul(through);
  const mesh = new THREE.Mesh(geo, m); mesh.receiveShadow = true; mesh.frustumCulled = false; mesh.name = 'grass';
  return { mesh, count, wind };
}
