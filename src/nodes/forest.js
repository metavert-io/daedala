// A forest to the horizon for a page (three.js WebGPU; browser-safe: import from 'daedala/nodes/forest'): the far trees of
// an ecoscatter (daedala/solvers/ecoscatter) drawn on the GPU as impostors (daedala/nodes/impostor), with no work on the CPU.
//
// The scatter is the same one: ecoscatter's lattice of sites `spacing` apart, fixed in the world, each kept by its own hash
// against density x spacing^2, jittered in its cell, given a species, size and turn by its hashes (hash01Node is
// rand.js's hash01 on the GPU, bit for bit). So the near trees a page scatters on the CPU and the far ones drawn here are
// the same trees, and handing one over from geometry to impostor moves nothing.
//
// Rings round the camera, each a square of lattice sites drawn as one instanced quad per site:
//   { to, every, grow }: sites out to `to` metres; every: 1 draws every site, 2 every other one in each direction (a quarter
//   of them, each standing for the four, `grow` times larger), and so on; rings hand over across `fade` metres either side
//   of their boundary, the trees both rings have kept whole and the others dissolving (each site's own hash against the
//   distance), so nothing pops.
//   createForest({ atlas, rings, spacing, jitter, seed, clump, density(xz), species(xz, u), ground(xz), fade, near, slots })
//     density(xz) -> stems/m^2 (a TSL node, as ecoscatter's density: 0 for none)
//     species(xz, u, site) -> { slot (atlas slot, -1 for none), height (m), tint (vec3) } (u: the site's species hash,
//       0..1; site: siteNode's, with its scale and turn)
//     ground(xz) -> y (the ground's height)
//     near: [a, b]: impostors dissolve in from a to b by each site's hash01(seed, i, k, 9) (the page's near geometry must
//       dissolve out over the same, by the same hash: a tree at (x, z) is site (floor(x / spacing), floor(z / spacing)))
//     slots: per atlas slot { centre, radius, across? }: its bounding sphere as shares of the tree's height (across: the
//       frame's half width, if it was baked narrower than the sphere: bakeImpostors' extent)
//     viewPos: a uniform vec3, the eye distances are measured from (cameraPosition if not given)
//   rings: [{ to, every, grow, parallax, blend }], each from the last one's `to` (the first from near[0]); parallax and
//     blend as impostorNodes (a ring's own, else createForest's parallax (0: the quad's own point, the cheapest) and 4):
//     e.g. { parallax: 6 } on the nearest ring marches each tree's depth so its silhouette holds, { blend: 1 } on the
//     farthest reads one view a pixel
//   -> { group, meshes, instances, update(camera) }
// siteNode({ i, k, spacing, jitter, seed, density, clump }) -> { xz, keep, u, scale, turn, h }: one site, for other uses.
// seed may be a number or a uint uniform (a page whose world, and so seed, changes keeps one material).
import * as THREE from 'three/webgpu';
import { Fn, float, int, uint, vec2, vec3, vec4, uniform, uniformArray, instanceIndex, floor, fract, max, min, clamp, smoothstep, mix, length, select, cameraPosition, screenCoordinate, varying, Discard, If, transformNormalToView } from 'three/tsl';
import { impostorNodes } from './impostor.js';
// (rand.js's hash01 for the page's own CPU side of the same scatter)
export { hash01 } from '../rand.js';

// rand.js's hash01 on the GPU: FNV-1a then a murmur-style finalise per integer, 32-bit wrapping arithmetic
export function hash01Node(...ints) {
  let h = uint(0x811c9dc5);
  for (const v of ints) {
    const x = typeof v === 'number' ? uint(v >>> 0) : uint(v);
    h = h.bitXor(x).mul(uint(0x01000193));
    h = h.bitXor(h.shiftRight(uint(13))).mul(uint(0x5bd1e995));
    h = h.bitXor(h.shiftRight(uint(15)));
  }
  return float(h).div(4294967296);
}

// one lattice site (i, k: int nodes), as ecoscatter's scatterArea makes it
export function siteNode({ i, k, spacing, jitter = 0.8, seed = 1, density, clump = null }) {
  const s = float(spacing), jit = float(Math.max(0, Math.min(1, jitter)));
  const x = float(i).add(0.5).add(hash01Node(seed, i, k, 1).sub(0.5).mul(jit)).mul(s);
  const z = float(k).add(0.5).add(hash01Node(seed, i, k, 2).sub(0.5).mul(jit)).mul(s);
  const xz = vec2(x, z);
  let d = density(xz);
  if (clump) { const cx = int(floor(x.div(clump.size))), cz = int(floor(z.div(clump.size))); d = d.mul(hash01Node(seed, cx, cz, 7).mul(2).sub(1).mul(clump.amount).add(1)); }
  const h3 = hash01Node(seed, i, k, 3);
  return { xz, keep: d.greaterThan(0).and(h3.lessThan(d.mul(spacing * spacing))), h3, u: hash01Node(seed, i, k, 4), scale: hash01Node(seed, i, k, 5).mul(0.5).add(0.75), turn: hash01Node(seed, i, k, 6).mul(Math.PI * 2) };
}

export function createForest({ atlas, rings, spacing = 4, jitter = 0.8, seed = 1, clump = null, density, species, ground, fade = 60, near = null, slots = null, roughness = 0.85, viewPos = null, albedoScale = 1, parallax = 0 }) {
  // (the eye the rings are measured from: a uniform the page sets, since cameraPosition is the light's in a shadow pass)
  const eye = viewPos ?? cameraPosition;
  const group = new THREE.Group(); group.name = 'forest';
  const quad = new THREE.PlaneGeometry(1, 1);
  // per atlas slot: the bounding sphere's centre height and radius, as shares of the tree's height
  const shape = uniformArray((slots ?? atlas.slots.map(() => ({ centre: 0.5, radius: 0.55 }))).map(q => new THREE.Vector2(q.centre, q.radius)), 'vec2');
  // (and the frame's half width across, as a share of the height: the radius unless the slot says, for frames baked narrower)
  const across = uniformArray((slots ?? atlas.slots.map(() => ({ radius: 0.55 }))).map(q => q.across ?? q.radius), 'float');
  const meshes = [];
  for (let r = 0; r < rings.length; r++) {
    const R = rings[r], every = R.every ?? 1, step = spacing * every, from = r ? rings[r - 1].to : (near ? near[0] : 0), to = R.to;
    const side = Math.ceil((2 * (to + fade)) / step) + 1, count = side * side;
    const U = { ox: uniform(0, 'int'), oz: uniform(0, 'int') };
    const geo = new THREE.InstancedBufferGeometry(); geo.index = quad.index; geo.setAttribute('position', quad.getAttribute('position')); geo.setAttribute('uv', quad.getAttribute('uv'));
    geo.instanceCount = count; geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
    // this instance's site: lattice cell (origin + (a, b)) * every of the base lattice
    const n = int(instanceIndex), a = n.mod(side), b = n.div(side), i = U.ox.add(a).mul(every), k = U.oz.add(b).mul(every);
    const site = siteNode({ i, k, spacing, jitter, seed, density, clump }), sp = species(site.xz, site.u, site);
    const gy = ground(site.xz), camD = length(vec3(site.xz.x, gy, site.xz.y).sub(eye)), hk = hash01Node(seed, i, k, 9);
    // the hand-overs, each tree drawn once: from the near trees (dissolving in by the site's own hash hk while the page's
    // geometry dissolves out by the same), and to the next ring out: a site that ring also has is handed to it whole at
    // the start of the band (it grows into its larger role across the band), the others dissolve out across it
    let vis = site.keep.and(sp.slot.greaterThanEqual(0));
    if (r === 0) vis = vis.and(near ? hk.lessThan(smoothstep(near[0], near[1], camD)) : camD.greaterThanEqual(0));
    else vis = vis.and(camD.greaterThanEqual(from - fade));
    if (r === rings.length - 1) vis = vis.and(hk.lessThan(smoothstep(to, to - fade, camD)));
    else {
      const e2 = rings[r + 1].every ?? 1, inNext = i.mod(e2).equal(0).and(k.mod(e2).equal(0));
      vis = vis.and(select(inNext, camD.lessThan(to - fade), hk.greaterThanEqual(smoothstep(to - fade, to + fade, camD))));
    }
    const grow = r ? mix(float(rings[r - 1].grow ?? 1), float(R.grow ?? 1), smoothstep(from - fade, from + fade, camD)) : float(R.grow ?? 1);
    const hgt = sp.height.mul(site.scale).mul(grow), slot = max(sp.slot, 0), sh = shape.element(int(slot));
    const imp = impostorNodes({ atlas, center: vec3(site.xz.x, gy.add(sh.x.mul(hgt)), site.xz.y), radius: sh.y.mul(hgt), extent: vec2(across.element(int(slot)), sh.y).mul(hgt), slot: float(slot), turn: site.turn, parallax: R.parallax ?? parallax, blend: R.blend ?? 4 });
    const mat = new THREE.MeshStandardNodeMaterial({ roughness, metalness: 0, side: THREE.DoubleSide });
    // (an instance with nothing to draw collapses to one point far below the ground)
    mat.positionNode = select(vis, imp.position, vec3(0, -1e6, 0));
    const vTint = varying(sp.tint, 'vForestTint');
    mat.colorNode = Fn(() => { If(imp.alpha.lessThan(0.42), () => { Discard(); }); return vec4(imp.albedo.mul(vTint).mul(albedoScale), 1); })();
    mat.normalNode = transformNormalToView(imp.normal);
    const mesh = new THREE.Mesh(geo, mat); mesh.frustumCulled = false; mesh.castShadow = false; mesh.receiveShadow = true; mesh.name = `forest-ring-${r}`;
    group.add(mesh); meshes.push({ mesh, U, side, step, count });
  }
  return {
    group, meshes, get instances() { return meshes.reduce((s, m) => s + m.count, 0); },
    // the rings follow the camera (snapped to their lattice: the sites stay put)
    update(camera) { for (const m of meshes) { const h = (m.side - 1) / 2; m.U.ox.value = Math.floor(camera.position.x / m.step) - h; m.U.oz.value = Math.floor(camera.position.z / m.step) - h; } },
  };
}
