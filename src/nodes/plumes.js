// Smoke and steam from many chimneys at once (browser-safe: import from 'daedala/nodes/plumes'), all on the GPU: each
// emitter is a few soft puffs drawn as camera-facing quads that rise, slow, grow, drift downwind, turn and thin out over
// their life, and start again; no per-frame work on the CPU and no simulation grid, so a city's hundreds of stacks cost a
// few thousand quads in one draw. Kinds: coal smoke (dark, long), steam (white, short-lived), wood smoke (blue-grey, low:
// charcoal clamps), kiln smoke (pale), fire (black with a glow at its root: foundries' cupolas). Each emitter has years
// (born, died) and a shift: 1 works day and night, 0 by day only (its fires banked at night, a wisp).
// createPlumes({ capacity, puffs }) -> { mesh, U: { time, year, tod, night, wind (vec3, m/s), haze }, set(k, e), count,
// commit() }; e = { x, y, z (the stack's top), kind, born, died, shift, scale, rate (0..1 how hard it works) }.
// puffAt(e, p, t, { wind, puffs }) is the shader's twin on the CPU: where puff p is at time t, its size and opacity.
import * as THREE from 'three/webgpu';
import { float, vec2, vec3, vec4, uniform, uniformArray, instancedBufferAttribute, positionGeometry, uv, cameraWorldMatrix, cameraPosition, normalize, mix, smoothstep, fract, hash, pow, length, clamp, max, min, mx_noise_float, int, floor, instanceIndex, select } from 'three/tsl';

export const PLUME_KINDS = { coal: 0, steam: 1, wood: 2, kiln: 3, fire: 4 };
// per kind: colour, rise (m/s at the start), life (s), size at birth and at the end (m), opacity, how far the wind takes it
export const PLUME_LOOK = [
  { colour: [0.2, 0.19, 0.18], rise: 3.2, life: 34, size0: 2.2, size1: 26, opacity: 0.62, drift: 1.0 },
  { colour: [0.95, 0.95, 0.95], rise: 3.6, life: 11, size0: 2.0, size1: 13, opacity: 0.55, drift: 0.8 },
  { colour: [0.6, 0.62, 0.66], rise: 1.4, life: 22, size0: 1.4, size1: 12, opacity: 0.38, drift: 0.7 },
  { colour: [0.72, 0.7, 0.66], rise: 2.0, life: 26, size0: 2.2, size1: 17, opacity: 0.45, drift: 0.9 },
  { colour: [0.1, 0.09, 0.085], rise: 4.0, life: 20, size0: 2.0, size1: 18, opacity: 0.7, drift: 1.0 },
];
const fractJS = v => v - Math.floor(v);
const hashJS = v => fractJS(Math.sin(v * 12.9898 + 4.1414) * 43758.5453);

// where puff p of emitter e is at time t: { position: [x, y, z], size, opacity, age (0..1) }; the rise slows as the puff
// cools (height ~ rise * life * a^0.7), the wind carries it more as it rises (drift * a), its size grows as sqrt(a)
export function puffAt(e, p, t, { wind = [2, 0, 0], puffs = 10, year = null, tod = 12 } = {}) {
  const L = PLUME_LOOK[e.kind ?? 0], seed = e.seed ?? 0, life = L.life * (0.8 + 0.4 * hashJS(seed + 1.7)) * (e.scale ?? 1);
  const a = fractJS(t / life + (p + hashJS(seed)) / puffs);
  const h = L.rise * life * Math.pow(a, 0.7) * 0.45 * (e.scale ?? 1), w = life * a * L.drift;
  const size = (L.size0 + (L.size1 - L.size0) * Math.sqrt(a)) * (e.scale ?? 1);
  const on = year === null ? 1 : (year >= (e.born ?? -1e9) && year < (e.died ?? 1e9) ? 1 : 0);
  const day = Math.min(1, Math.max(0, (tod - 5.5))) * Math.min(1, Math.max(0, (19.5 - tod)));
  const shift = (e.shift ?? 1) ? 1 : 0.15 + 0.85 * day;
  const opacity = L.opacity * (a >= 0.025 ? 1 : (a / 0.025) ** 2 * (3 - 2 * a / 0.025)) * Math.pow(1 - a, 1.6) * on * shift * (0.35 + 0.65 * (e.rate ?? 1));
  return { position: [e.x + wind[0] * w, e.y + h + wind[1] * w, e.z + wind[2] * w], size, opacity, age: a };
}

export function createPlumes({ capacity = 512, puffs = 12 } = {}) {
  const n = capacity * puffs;
  const A = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4), B = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4), Cc = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4);
  const geo = new THREE.PlaneGeometry(1, 1);
  geo.setAttribute('pa', A); geo.setAttribute('pb', B); geo.setAttribute('pc', Cc);
  const U = { time: uniform(0), year: uniform(2020), tod: uniform(12), night: uniform(0), wind: uniform(new THREE.Vector3(2, 0, 0)), sun: uniform(new THREE.Vector3(0.4, 0.8, 0.3)) };
  const LK = uniformArray(PLUME_LOOK.map(l => new THREE.Vector4(l.rise, l.life, l.size0, l.size1)), 'vec4');
  const LC = uniformArray(PLUME_LOOK.map(l => new THREE.Vector4(...l.colour, l.opacity)), 'vec4');
  const LD = uniformArray(PLUME_LOOK.map(l => l.drift), 'float');
  const pa = instancedBufferAttribute(A), pb = instancedBufferAttribute(B), pc = instancedBufferAttribute(Cc);
  const kind = int(pb.x), look = LK.element(kind), col = LC.element(kind), scale = pa.w, seed = pc.y;
  const p = float(instanceIndex).mod(puffs);
  const life = look.y.mul(hash(seed.add(1.7)).mul(0.4).add(0.8)).mul(scale);
  const a = fract(U.time.div(life).add(p.add(hash(seed)).div(puffs)));
  const rise = look.x.mul(life).mul(pow(a, 0.7)).mul(0.45).mul(scale), w = life.mul(a).mul(LD.element(kind));
  // turbulence: the puff wanders as it grows (a noise of where it is and of its age)
  const base = pa.xyz.add(vec3(0, rise, 0)).add(U.wind.mul(w));
  const wob = vec3(mx_noise_float(base.mul(0.03).add(vec3(seed, 0, a.mul(2)))), mx_noise_float(base.mul(0.03).add(vec3(0, seed, 7.1))).mul(0.4), mx_noise_float(base.mul(0.03).add(vec3(3.3, a.mul(2), seed)))).mul(a.mul(look.w).mul(0.6));
  const centre = base.add(wob);
  const size = look.z.add(look.w.sub(look.z).mul(a.sqrt())).mul(scale);
  const right = normalize(cameraWorldMatrix.element(0).xyz), up = normalize(cameraWorldMatrix.element(1).xyz);
  // each puff turned by its own angle, so the soft discs do not line up
  const ang = hash(seed.add(p.mul(3.7))).mul(6.283), ca = ang.cos(), sa = ang.sin(), q = positionGeometry.xy;
  const qr = vec2(q.x.mul(ca).sub(q.y.mul(sa)), q.x.mul(sa).add(q.y.mul(ca)));
  const year = U.year, on = select(year.greaterThanEqual(pb.y).and(year.lessThan(pb.z)), float(1), float(0));
  const day = clamp(U.tod.sub(5.5), 0, 1).mul(clamp(float(19.5).sub(U.tod), 0, 1));
  const shift = mix(day.mul(0.85).add(0.15), float(1), pb.w);
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide });
  m.positionNode = centre.add(right.mul(qr.x.mul(size))).add(up.mul(qr.y.mul(size)));
  // a soft round puff with a billowing edge; thinner near the eye (no wall of smoke in the camera's face)
  const r = length(uv().sub(0.5)).mul(2), edge = mx_noise_float(vec3(uv().mul(3.1), seed.add(p))).mul(0.3);
  const near = smoothstep(4, 30, length(centre.sub(cameraPosition)));
  const alpha = col.w.mul(smoothstep(0, 0.025, a)).mul(pow(float(1).sub(a), 1.6)).mul(smoothstep(1, 0.35, r.add(edge))).mul(on).mul(shift).mul(pc.x.mul(0.65).add(0.35)).mul(near);
  // lit by the sky: the sunlit side brighter, the smoke thinning toward a paler grey as it ages; dark at night but for a
  // fire's glow at its root
  const light = float(1).sub(U.night).mul(0.75).add(0.12).mul(float(0.85).add(qr.y.mul(0.3)));
  const c = mix(col.xyz, vec3(0.62, 0.62, 0.64), a.mul(0.55)).mul(light);
  const glow = select(kind.equal(4), vec3(1.0, 0.45, 0.12).mul(pow(float(1).sub(a), 6)).mul(U.night.mul(2.5).add(0.3)), vec3(0));
  m.colorNode = c.add(glow);
  m.opacityNode = alpha;
  const mesh = new THREE.Mesh(geo, m); mesh.count = 0; mesh.frustumCulled = false; mesh.name = 'plumes'; mesh.renderOrder = 2;
  let count = 0, dirty = false;
  return {
    mesh, U, puffs, capacity,
    get count() { return count; },
    set count(v) { count = Math.min(capacity, v); mesh.count = count * puffs; },
    set(k, e) {
      if (k >= capacity) return;
      for (let j = 0; j < puffs; j++) {
        const i = (k * puffs + j) * 4;
        A.array[i] = e.x; A.array[i + 1] = e.y; A.array[i + 2] = e.z; A.array[i + 3] = e.scale ?? 1;
        B.array[i] = e.kind ?? 0; B.array[i + 1] = e.born ?? -1e9; B.array[i + 2] = e.died ?? 1e9; B.array[i + 3] = e.shift ?? 1;
        Cc.array[i] = e.rate ?? 1; Cc.array[i + 1] = e.seed ?? k * 1.618;
      }
      dirty = true;
    },
    // (instance buffers sent once when they change, only the instances in use: no DynamicDrawUsage)
    commit() { if (!dirty) return; for (const at of [A, B, Cc]) { at.clearUpdateRanges(); at.addUpdateRange(0, Math.max(1, count * puffs) * 4); at.needsUpdate = true; } dirty = false; },
  };
}
