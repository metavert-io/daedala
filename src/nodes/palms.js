// Coconut palms for a page (three.js WebGPU; browser-safe: import from 'daedala/nodes/palms'): a palm's geometry built on
// the CPU from a seed, and one material for all its parts that moves it in the wind and lets a low sun through its leaves.
// Build a few, then place them many times (InstancedMesh: each instance's own sway from its index).
//
// palmGeometry(seed, o) -> { geometry, height, crown: [x, y, z] }: in the palm's own frame, its foot at the origin, leaning
// toward -z (turn the instance to lean it where it should: palms on a shore lean toward the open light over the water).
//   - the trunk: a tapering tube (o.radius [foot, top], 0.21 to 0.12 m) on a curve leaning by o.lean of its height, ringed
//     by leaf scars every o.scar m (0.075), swollen at the foot (the bole);
//   - the crown: o.fronds fronds (22 to 28) o.frondLength m long (4 to 5.5), each a rachis arching out and drooping (the
//     older, lower fronds more), with o.leaflets pairs of leaflets (58) 0.6 to 1.1 m long hanging from it in a V, swept
//     toward its tip; o.dead fronds (3) hanging brown below; a cluster of o.coconuts (6 to 14, 0.11 m) under it.
//   Numbers from coconut palms (Cocos nucifera): trunks 0.25 to 0.45 m across, 10 to 25 m tall; fronds 4 to 6 m with 200
//   to 250 leaflets 0.6 to 1 m long; ranges where a palm is drawn from them by its seed. Height o.height [9, 18] (chosen).
//   Attributes besides position, normal and uv: wind (vec4: share of the height up the trunk, place along a frond 0..1,
//   leaflet tip weight 0..1, frond id) and kind (0 trunk, 1 leaf, 2 dead leaf, 3 coconut).
// palmMaterial({ wind (vec3 uniform, m/s), sunDir (vec3 uniform, toward the sun), sunIrradiance (colour uniform: what the
//   sun's light carries), time (uniform, s), colors }) -> a MeshStandardNodeMaterial: the trunk grey-brown with its scars,
//   leaflets yellow-green (older fronds yellower), dead leaves brown, coconuts green-gold (linear albedos chosen from
//   photographs: leaflets 0.1 to 0.2 in green, trunks about 0.15); the leaves lit from behind where the camera looks
//   toward the sun through them (thin-leaf transmission: their own colour times the sun's light, 0.55, chosen); the crown
//   swaying with the wind (the trunk bending by its height share squared, about 0.15 m at the top in 7 m/s, gusty), fronds
//   bobbing by how far out they are, leaflets fluttering at their tips (chosen amplitudes).
import * as THREE from 'three/webgpu';
import { attribute, positionLocal, positionWorld, cameraPosition, vec3, float, normalize, mix, smoothstep, max, dot, pow, sin, mx_noise_float, instanceIndex, select } from 'three/tsl';

export const PALM_DEFAULTS = Object.freeze({ height: [9, 18], lean: [0.12, 0.34], radius: [0.21, 0.12], scar: 0.075, fronds: [22, 28], frondLength: [4, 5.5], leaflets: 58, dead: 3, coconuts: [6, 14] });

function rng(seed) { let s = (seed >>> 0) || 1; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const pick = (R, [a, b]) => a + (b - a) * R();

export function palmGeometry(seed = 1, options = {}) {
  const o = { ...PALM_DEFAULTS, ...options }, R = rng(seed);
  const H = pick(R, o.height), lean = pick(R, o.lean), bend = 0.25 + 0.5 * R();
  const P = [], N = [], UV = [], W = [], K = [], I = [];
  const push = (p, n, uv, w, k) => { P.push(p[0], p[1], p[2]); N.push(n[0], n[1], n[2]); UV.push(uv[0], uv[1]); W.push(w[0], w[1], w[2], w[3]); K.push(k); return P.length / 3 - 1; };
  // the trunk's axis: leaning toward -z by `lean` of its height, curving back toward upright near the top by `bend`
  const wob = t => 0.5 + 0.5 * Math.sin(t * 5 + seed);
  const axis = t => [0.024 * H * (wob(t) - 0.5), t * H, -lean * H * (t * t * (1 - 0.45 * bend) + t * 0.27 * bend)];
  const tangent = t => { const a = axis(Math.max(0, t - 0.01)), b = axis(Math.min(1, t + 0.01)); return norm([b[0] - a[0], b[1] - a[1], b[2] - a[2]]); };
  const RINGS = 48, SEG = 12;
  for (let r = 0; r <= RINGS; r++) {
    const t = r / RINGS, c = axis(t), T = tangent(t), rad = (o.radius[1] + (o.radius[0] - o.radius[1]) * (1 - t)) * (1 + 0.5 * Math.exp(-t * 30));
    const X = norm(cross(Math.abs(T[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], T)), Y = cross(T, X);
    for (let s = 0; s <= SEG; s++) {
      const a = s / SEG * Math.PI * 2, n = [0, 1, 2].map(i => X[i] * Math.cos(a) + Y[i] * Math.sin(a));
      push([c[0] + n[0] * rad, c[1] + n[1] * rad, c[2] + n[2] * rad], n, [s / SEG, t * H / o.scar], [t, 0, 0, 0], 0);
    }
  }
  for (let r = 0; r < RINGS; r++) for (let s = 0; s < SEG; s++) { const a = r * (SEG + 1) + s, b = a + SEG + 1; I.push(a, b, a + 1, a + 1, b, b + 1); }
  // the crown
  const top = axis(1), nF = Math.round(pick(R, o.fronds));
  for (let f = 0; f < nF + o.dead; f++) {
    const dead = f >= nF, age = dead ? 1 : f / nF;
    const az = f * 2.39996 + R() * 0.3, L = dead ? 0.6 * o.frondLength[1] : pick(R, o.frondLength) * (1 - 0.15 * (1 - age));
    const up0 = dead ? -1.2 : 1.1 - 1.4 * age + 0.2 * R(), droop = dead ? 0.2 : 0.9 + 0.8 * age, th0 = Math.atan(up0);
    const dir = [Math.cos(az), 0, Math.sin(az)], side = norm(cross(dir, [0, 1, 0])), k = dead ? 2 : 1;
    const rach = u => { const h = L * u * Math.cos(th0 * (1 - 0.5 * u)), v = L * (u * Math.sin(th0) - droop * 0.6 * u * u); return [top[0] + dir[0] * h, top[1] + 0.15 + v, top[2] + dir[2] * h]; };
    for (let q = 0; q < 12; q++) {
      const u0 = q / 12, u1 = (q + 1) / 12, a0 = rach(u0), a1 = rach(u1), w0 = 0.04 * (1 - u0) + 0.008, w1 = 0.04 * (1 - u1) + 0.008;
      const i0 = push([a0[0] - side[0] * w0, a0[1], a0[2] - side[2] * w0], [0, 1, 0], [0, u0], [1, u0, 0, f], k), i1 = push([a0[0] + side[0] * w0, a0[1], a0[2] + side[2] * w0], [0, 1, 0], [1, u0], [1, u0, 0, f], k);
      const i2 = push([a1[0] - side[0] * w1, a1[1], a1[2] - side[2] * w1], [0, 1, 0], [0, u1], [1, u1, 0, f], k), i3 = push([a1[0] + side[0] * w1, a1[1], a1[2] + side[2] * w1], [0, 1, 0], [1, u1], [1, u1, 0, f], k);
      I.push(i0, i2, i1, i1, i2, i3);
    }
    const pairs = dead ? Math.round(o.leaflets * 0.3) : o.leaflets;
    for (let q = 1; q <= pairs; q++) {
      const u = q / (pairs + 1), base = rach(u), ahead = rach(Math.min(1, u + 0.02)), along = norm([ahead[0] - base[0], ahead[1] - base[1], ahead[2] - base[2]]);
      const sideL = norm(cross(along, [0, 1, 0])), len = (0.6 + 0.5 * Math.sin(Math.PI * Math.min(1, u * 1.15))) * (dead ? 0.7 : 1), wid = 0.05;
      for (const sg of [-1, 1]) {
        const hang = dead ? 1.3 : 0.55 + 0.35 * age + 0.15 * R(), sweep = 0.55;
        const d = norm([sideL[0] * sg * Math.cos(hang) + along[0] * sweep, -Math.sin(hang), sideL[2] * sg * Math.cos(hang) + along[2] * sweep]);
        const w = norm(cross(d, sideL)).map(v => v * wid), nrm = norm(cross(d, along));
        let prev = null;
        for (let g = 0; g <= 2; g++) {
          const v = g / 2, sag = 0.18 * v * v * len, p = [base[0] + d[0] * len * v, base[1] + d[1] * len * v - sag, base[2] + d[2] * len * v], ww = 1 - 0.8 * v;
          const a = push([p[0] - w[0] * ww, p[1] - w[1] * ww, p[2] - w[2] * ww], nrm, [0, v], [1, u, v, f], k), b = push([p[0] + w[0] * ww, p[1] + w[1] * ww, p[2] + w[2] * ww], nrm, [1, v], [1, u, v, f], k);
          if (prev) I.push(prev[0], a, prev[1], prev[1], a, b);
          prev = [a, b];
        }
      }
    }
  }
  // the coconuts
  const nut = new THREE.IcosahedronGeometry(0.11, 1), np = nut.attributes.position.array, nn = nut.attributes.normal.array, nC = Math.round(pick(R, o.coconuts));
  for (let c = 0; c < nC; c++) {
    const a = R() * Math.PI * 2, rr = 0.18 + 0.12 * R(), cy = top[1] - 0.15 - 0.25 * R(), first = P.length / 3;
    for (let v = 0; v < np.length / 3; v++) push([top[0] + Math.cos(a) * rr + np[v * 3], cy + np[v * 3 + 1] * 1.15, top[2] + Math.sin(a) * rr + np[v * 3 + 2]], [nn[v * 3], nn[v * 3 + 1], nn[v * 3 + 2]], [0, 0], [1, 0, 0, 0], 3);
    for (let v = 0; v < np.length / 3; v++) I.push(first + v);
  }
  nut.dispose();
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2)); g.setAttribute('wind', new THREE.Float32BufferAttribute(W, 4)); g.setAttribute('kind', new THREE.Float32BufferAttribute(K, 1));
  g.setIndex(I); g.computeBoundingSphere();
  return { geometry: g, height: H, crown: top };
}

export const PALM_COLORS = Object.freeze({ trunk: [0.16, 0.14, 0.12], scar: [0.1, 0.085, 0.07], leaf: [0.075, 0.13, 0.03], oldLeaf: [0.2, 0.19, 0.05], dead: [0.2, 0.13, 0.07], coconut: [0.14, 0.13, 0.04] });

export function palmMaterial({ wind, sunDir, sunIrradiance, time, colors = {}, transmission = 0.55 }) {
  const C = { ...PALM_COLORS, ...colors }, v3 = a => vec3(...a);
  const mat = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide });
  const W = attribute('wind'), kind = attribute('kind'), seedI = float(instanceIndex).mul(0.6180339);
  const speed = wind.length(), gust = mx_noise_float(vec3(time.mul(0.25), seedI, 0.3)).mul(0.5).add(0.75);
  const sway = sin(time.mul(1.1).add(seedI.mul(6.28))).mul(0.5).add(0.5).mul(gust);
  const bendT = W.x.mul(W.x).mul(0.15).mul(sway).mul(speed.div(7));
  const bob = W.y.mul(W.y).mul(sin(time.mul(2.3).add(W.w.mul(1.7)).add(seedI.mul(11.0)))).mul(0.12).mul(gust);
  const flutter = W.z.mul(mx_noise_float(positionLocal.mul(1.3).add(vec3(time.mul(5.5), 0, seedI)))).mul(0.06).mul(gust);
  const wdir = normalize(wind.add(vec3(1e-4, 0, 0)));
  mat.positionNode = positionLocal.add(wdir.mul(bendT.add(W.y.mul(0.25).mul(sway)).add(flutter))).add(vec3(0, bob.add(flutter.mul(0.7)), 0));
  const uv = attribute('uv'), ring = smoothstep(0.35, 0.5, sin(uv.y.mul(Math.PI * 2)).mul(0.5).add(0.5));
  const trunk = mix(v3(C.trunk), v3(C.scar), ring).mul(mx_noise_float(vec3(uv.x.mul(6), uv.y.mul(0.05), 0)).mul(0.2).add(0.95));
  const ageY = W.y.mul(0.4).add(mx_noise_float(vec3(W.w, seedI, 1)).mul(0.25));
  const leaf = mix(v3(C.leaf), v3(C.oldLeaf), smoothstep(0.2, 0.6, ageY)).mul(mx_noise_float(positionLocal.mul(4)).mul(0.15).add(0.95));
  const col = select(kind.lessThan(0.5), trunk, select(kind.lessThan(1.5), leaf, select(kind.lessThan(2.5), v3(C.dead), v3(C.coconut))));
  mat.colorNode = col;
  mat.roughnessNode = select(kind.lessThan(0.5), float(0.9), float(0.55));
  const view = normalize(positionWorld.sub(cameraPosition)), back = pow(max(dot(view, normalize(sunDir)), 0), 4);
  mat.emissiveNode = select(kind.greaterThan(0.5).and(kind.lessThan(2.5)), sunIrradiance.mul(col).mul(back).mul(transmission), vec3(0));
  return mat;
}
