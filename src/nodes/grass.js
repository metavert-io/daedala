// Grass for a page (three.js WebGPU; browser-safe: import from 'daedala/nodes/grass'): clumps of blades round the camera,
// placed on the GPU, rooted on your ground, where your density says, in your colours, bending in the wind; thinning with
// distance and shrinking into the ground at the edge, where the ground's own texture carries on.
//
// The clumps stand on square lattices fixed in the world (one per ring, each coarser than the last), each lattice site
// kept by its own hash against the density and jittered in its cell: moving the camera moves no clump, it only brings new
// ones in at the edge. Rings hand over across `band` metres by each clump's hash, so nothing pops; the last ring's clumps
// shrink into the ground over its last few metres.
//
// createGrass(renderer, { ground, density, color, height, rings, blades = 4, band = 3, seed = 1, width = 0.012, spread = 0.06,
//   root = 0.4 }): blades a clump, each `width` m wide at its foot, scattered over `spread` m (the first ring's; wider rings'
//   clumps spread in proportion to their spacing); root: the colour's share at the foot (shade among the blades)
//   ground(xz) -> y, density(xz) -> 0..1 (the share of sites with a clump), color(xz) -> vec3 (linear, the blades' middle
//   colour), height(xz) -> m (a clump's tallest blade): TSL functions of a vec2, run in compute passes (no derivatives:
//   textures need .level(), storage buffers are fine) only when the camera has moved; ground in one pass, density in a
//   second, colour and height in a third, so each may read up to seven storage buffers of its own.
//   rings: [{ to: 14, spacing: 0.3 }, { to: 38, spacing: 0.75 }]: clumps `spacing` apart out to `to` metres (a ring's own
//   `blades` if it gives one: fewer in the far ring, where they are a pixel or two).
// -> { group, update(camera), U: { wind (vec2, m/s), gust, time }, count, rings }
//   update(camera) each frame (cheap unless the camera moved a fifth of the finest spacing). U.wind leans the blades and
//   sets how fast gusts run across the grass.
// clumpSites(ring, camX, camZ, seed) -> plain JS twin of the lattice (sites, keep hashes), for checks.
import * as THREE from 'three/webgpu';
import { Fn, float, int, uint, vec2, vec3, vec4, uniform, instancedArray, instanceIndex, attribute, floor, fract, max, min, clamp, smoothstep, mix, length, select, sin, cos, normalize, time as tslTime, positionLocal, If } from 'three/tsl';

const RINGS = [{ to: 14, spacing: 0.3 }, { to: 38, spacing: 0.75 }];
// (an integer hash of a lattice site and a channel, 0..1: the same on the CPU and the GPU)
const mixJS = h => { h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0; h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0; return (h ^ (h >>> 16)) >>> 0; };
export const siteHashJS = (i, k, seed, c) => mixJS((Math.imul(i | 0, 0x27d4eb2d) ^ Math.imul(k | 0, 0x165667b1) ^ Math.imul((seed + c * 101) | 0, 0x9e3779b1)) >>> 0) / 4294967296;
const siteHash = (i, k, seed, c) => {
  let h = uint(i).mul(uint(0x27d4eb2d)).bitXor(uint(k).mul(uint(0x165667b1))).bitXor(uint(int(seed).add(c * 101)).mul(uint(0x9e3779b1)));
  h = h.bitXor(h.shiftRight(uint(16))).mul(uint(0x85ebca6b)); h = h.bitXor(h.shiftRight(uint(13))).mul(uint(0xc2b2ae35)); h = h.bitXor(h.shiftRight(uint(16)));
  return float(h.shiftRight(uint(8))).div(16777216);
};
// the lattice a ring draws round a camera: G x G sites from the camera's cell
const ringSize = r => Math.ceil((2 * r.to) / r.spacing) + 2;
export function clumpSites(ring, camX, camZ, seed = 1) {
  const G = ringSize(ring), i0 = Math.floor(camX / ring.spacing) - Math.floor(G / 2), k0 = Math.floor(camZ / ring.spacing) - Math.floor(G / 2), out = [];
  for (let b = 0; b < G; b++) for (let a = 0; a < G; a++) {
    const i = i0 + a, k = k0 + b, x = (i + 0.5 + (siteHashJS(i, k, seed, 0) - 0.5) * 0.9) * ring.spacing, z = (k + 0.5 + (siteHashJS(i, k, seed, 1) - 0.5) * 0.9) * ring.spacing;
    out.push({ i, k, x, z, keep: siteHashJS(i, k, seed, 2), hand: siteHashJS(i, k, seed, 3) });
  }
  return out;
}

// one clump: `blades` tapered blades of three segments, turned about the clump's middle (local: x across, y up 0..1)
function clumpGeometry(blades, seed, spread) {
  const P = [], B = [], I = []; let r = (seed * 2654435761) >>> 0; const rnd = () => { r = mixJS(r + 0x9e3779b9); return r / 4294967296; };
  for (let b = 0; b < blades; b++) {
    const a = (b / blades) * Math.PI * 2 + rnd() * 1.2, ox = (rnd() - 0.5) * spread, oz = (rnd() - 0.5) * spread, hs = 0.45 + 0.55 * rnd(), lean = 0.15 + 0.35 * rnd(), base = P.length / 3;
    const lv = [0, 0.35, 0.7, 1];
    for (let l = 0; l < lv.length; l++) {
      const t = lv[l], w = (1 - t) * 0.9 + 0.1;   // (tapering to a point)
      if (l === lv.length - 1) { P.push(0, t, 0); B.push(a, ox, oz, hs, lean, t, 0); continue; }
      for (const s of [-1, 1]) { P.push(s * w, t, 0); B.push(a, ox, oz, hs, lean, t, s); }
    }
    // (two quads and the tip's triangle)
    for (let l = 0; l < 2; l++) { const q = base + l * 2; I.push(q, q + 1, q + 3, q, q + 3, q + 2); }
    I.push(base + 4, base + 5, base + 6);
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  // blade: (angle, offset x, offset z, height share, lean); bladeT: (height along, side)
  const BA = [], BT = []; for (let j = 0; j < B.length; j += 7) { BA.push(B[j], B[j + 1], B[j + 2], B[j + 3]); BT.push(B[j + 4], B[j + 5], B[j + 6]); }
  g.setAttribute('blade', new THREE.Float32BufferAttribute(BA, 4)); g.setAttribute('bladeT', new THREE.Float32BufferAttribute(BT, 3));
  g.setIndex(I);
  return g;
}

export function createGrass(renderer, { ground, density, color, height = () => float(0.45), rings = RINGS, blades = 4, band = 3, seed = 1, width = 0.012, roughness = 0.75, spread = 0.06, root = 0.4 }) {
  const group = new THREE.Group(); group.name = 'grass';
  const U = { wind: uniform(new THREE.Vector2(2, 1)), gust: uniform(0.6), time: tslTime };
  const out = rings.map((ring, ri) => {
    const G = ringSize(ring), N = G * G, from = ri ? rings[ri - 1].to : 0, last = ri === rings.length - 1;
    const pos = instancedArray(N, 'vec4'), col = instancedArray(N, 'vec4');
    const R = { origin: uniform(new THREE.Vector2()), cam: uniform(new THREE.Vector2()) };
    // three passes, so each reads only what its function needs (WebGPU allows 8 storage buffers a stage): where each site's
    // clump stands and the ground under it; whether it is there (density, the rings' hand-over, the last ring's shrinking:
    // 0 for none); its height and colour
    const site = () => { const a = int(instanceIndex).mod(G), b = int(instanceIndex).div(G), i = int(R.origin.x).add(a), k = int(R.origin.y).add(b); return { i, k }; };
    const place = Fn(() => {
      const { i, k } = site();
      const xz = vec2(float(i).add(0.5).add(siteHash(i, k, seed, 0).sub(0.5).mul(0.9)), float(k).add(0.5).add(siteHash(i, k, seed, 1).sub(0.5).mul(0.9))).mul(ring.spacing);
      pos.element(instanceIndex).assign(vec4(xz.x, ground(xz), xz.y, 0));
    })().compute(N);
    const thin = Fn(() => {
      const { i, k } = site(), p = pos.element(instanceIndex), xz = p.xz, d = length(xz.sub(R.cam)), hand = siteHash(i, k, seed, 3);
      // (in this ring: past the last ring's edge, the band shared by each clump's hash; short of this ring's edge, the same
      // way, or shrinking into the ground at the last one)
      const inner = ri ? smoothstep(from - band / 2, from + band / 2, d).greaterThan(hand) : d.greaterThan(-1);
      const outer = last ? d.lessThan(ring.to) : smoothstep(ring.to + band / 2, ring.to - band / 2, d).greaterThan(hand);
      const keep = siteHash(i, k, seed, 2).lessThan(density(xz)).and(inner).and(outer);
      p.w.assign(select(keep, last ? smoothstep(ring.to, ring.to - 6, d) : float(1), float(0)));
    })().compute(N);
    const paint = Fn(() => {
      const { i, k } = site(), p = pos.element(instanceIndex);
      If(p.w.greaterThan(0), () => {
        p.w.assign(p.w.mul(height(p.xz)).mul(siteHash(i, k, seed, 4).mul(0.5).add(0.75)));
        col.element(instanceIndex).assign(vec4(color(p.xz), siteHash(i, k, seed, 5)));
      });
    })().compute(N);
    // the blades: placed, turned, leaning and bending in the wind (quadratic in their height), tapering
    const geo = clumpGeometry(ring.blades ?? blades, seed + ri, spread * (ri ? rings[ri].spacing / rings[0].spacing : 1)); geo.instanceCount = N; geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
    const mat = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide, roughness });
    const P = pos.element(instanceIndex), C = col.element(instanceIndex), BA = attribute('blade', 'vec4'), BT = attribute('bladeT', 'vec3');
    const turn = BA.x.add(C.w.mul(6.283)), ca = cos(turn), sa = sin(turn), hgt = P.w.mul(BA.w), t = BT.y;
    const gust = sin(P.x.mul(0.35).sub(U.time.mul(length(U.wind)).mul(0.6)).add(P.z.mul(0.21))).mul(0.5).add(0.5);
    const bend = vec2(ca, sa).mul(BT.x).add(U.wind.mul(0.06).mul(gust.mul(U.gust).add(0.4))).add(vec2(sin(U.time.mul(2.1).add(C.w.mul(40))), cos(U.time.mul(1.7).add(C.w.mul(31)))).mul(0.04));
    const w = width * 1.0, local = vec3(ca.negate().mul(positionLocal.x).mul(w).mul(BA.w.mul(0.5).add(0.5)), positionLocal.y.mul(hgt), sa.mul(positionLocal.x).mul(w).mul(BA.w.mul(0.5).add(0.5)));
    const off = bend.mul(t.mul(t)).mul(hgt);
    mat.positionNode = select(P.w.greaterThan(0.001), vec3(P.x.add(BA.y).add(local.x).add(off.x), P.y.add(local.y).sub(off.length().mul(t).mul(0.3)), P.z.add(BA.z).add(local.z).add(off.y)), vec3(0, -1e5, 0));
    // (no normals of their own: lit as the ground under them is, as a meadow's many blades look from a step away)
    mat.colorNode = mix(C.xyz.mul(root), C.xyz.mul(vec3(1.0, 1.04, 0.9)), t.mul(t.mul(-0.4).add(1.4)).clamp(0, 1));
    const mesh = new THREE.Mesh(geo, mat); mesh.frustumCulled = false; mesh.castShadow = false; mesh.receiveShadow = true; mesh.name = `grass-${ri}`;
    group.add(mesh);
    return { ring, G, N, R, place, thin, paint, mesh, pos, col, last: null };
  });
  const api = {
    group, U, rings: out,
    get count() { return out.reduce((s, r) => s + r.N, 0); },
    // (re-placed when the camera has moved a fifth of a ring's spacing)
    update(camera, force = false) {
      const c = camera.position, jobs = [];
      for (const r of out) {
        if (!force && r.last && Math.hypot(c.x - r.last[0], c.z - r.last[1]) < r.ring.spacing * 0.2) continue;
        r.last = [c.x, c.z];
        r.R.origin.value.set(Math.floor(c.x / r.ring.spacing) - Math.floor(r.G / 2), Math.floor(c.z / r.ring.spacing) - Math.floor(r.G / 2));
        r.R.cam.value.set(c.x, c.z);
        jobs.push(r.place, r.thin, r.paint);
      }
      if (jobs.length) renderer.compute(jobs);
    },
    // for checks: the placed clumps of a ring as plain numbers (x, y, z, height)
    async read(ri = 0) { return new Float32Array(await renderer.getArrayBufferAsync(out[ri].pos.value)); },
  };
  return api;
}
