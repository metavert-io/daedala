// What lies loose on the ground near the camera, as real meshes (three.js; import from 'daedala/nodes/litter'): they
// cast shadows and stand out against the sky at a low eye, where a ground's texture cannot. Pebbles (an icosphere pushed
// about by noise, flattened, worn angular, its base cut flat-ish), dead twigs and stems (bent, tapering, a side branch or
// two) and bark chips (curled), each set drawn as instanced meshes of a few variants.
//
//   const litter = scatterLitter({ heightAt(x, z), seed, sets: [set, ...] }) -> { group, meshes, counts }
//   a set: { name, geometry(variant) -> BufferGeometry, variants, count (per variant), tries (per variant),
//     place(random, try) -> [x, z] or null, exclude(x, z) -> true to skip, keep(x, z) -> 0..1 the chance one stays
//     (density: a draw over it is passed by), size: drawn [least, spread(, power)] (its scale), sink: drawn [least,
//     spread] (sunk by size x that) or lift (m above the ground), tilt: [x, z] (radians, either way), turn (its yaw's
//     range), palette (daedala/ground/stones palette: a colour per instance), shade: [least, spread] and varnish (how
//     much a varnished kind is darkened), jitter: { saturation } (each pebble's own, either way), tone(random) -> 0..1 (a
//     'tone' instance attribute instead), material,
//     castShadow, receiveShadow }
//   Sets are placed in order from one seeded draw, each variant in turn; within a variant, up to `tries` places, until
//   `count` stand. The draw order within a set is: the place, keep, size, sink, tilt x, yaw, tilt z, then the colour or tone.
//
//   pebbleGeometry(seed, { detail, cuts }) (cuts: planes through it, an angular clast), twigGeometry(seed, { length, radius }),
//   barkChipGeometry({ curl })
//   pebbleMaterial(), litterMaterial({ dark, pale, roughness, grain })   (a tone attribute mixes dark to pale)
//   annulus({ centre, radius: [least, spread], bias }) -> place: evenly round a centre (bias 0.5: even over the area)
//   aroundSources(sources, { share, spread, drift, skip, elsewhere }) -> place: near sources ({ x, z, radius }: shrubs, a
//     woodpile), `share` of them, blown `drift` (a vector, x the source's radius) downwind; the rest from `elsewhere`
import * as THREE from 'three/webgpu';
import { attribute, vec3, mix, positionLocal, mx_noise_float } from 'three/tsl';
import { seeded, draw } from '../ground/common.js';
import { checkPalette } from '../ground/stones.js';

export const LITTER_LIMITS = Object.freeze({ sets: 64, variants: 64, count: 1 << 16, tries: 1 << 22 });
const lin = c => (c / 255) ** 2.2;

/** A pebble: an icosphere pushed about by noise, flattened, worn angular, its base cut flat-ish (radius about 1). */
export function pebbleGeometry(seed, { detail = 2, cuts = 0 } = {}) {
  const g = new THREE.IcosahedronGeometry(1, Math.max(0, Math.min(5, detail | 0))), P = g.attributes.position, R = seeded(seed);
  if (!(Number.isInteger(cuts) && cuts >= 0 && cuts <= 16)) throw new Error(`pebbleGeometry: cuts must be a whole number from 0 to 16, got ${cuts}`);
  const k = [R() * 9, R() * 9, R() * 9], fl = 0.45 + 0.3 * R(), sx = 0.8 + 0.4 * R();
  for (let i = 0; i < P.count; i++) {
    let x = P.getX(i), y = P.getY(i), z = P.getZ(i);
    const n = 1 + 0.16 * Math.sin(x * 2.7 + k[0]) * Math.sin(y * 3.1 + k[1]) + 0.12 * Math.sin(z * 3.7 + k[2]) * Math.sin(x * 2.3 - k[1]);
    // (worn angular: a few planar faces pushed in)
    const facet = Math.max(0, Math.abs(x * 0.6 + z * 0.8) - 0.75) * 0.6;
    x *= n * sx; z *= n / sx; y *= n * fl; y = y < -0.2 * fl ? -0.2 * fl + (y + 0.2 * fl) * 0.3 : y;
    P.setXYZ(i, x * (1 - facet), y, z * (1 - facet));
  }
  // (an angular clast: planes cut through it, each point beyond one brought back onto it, so its faces are flat and its
  // edges sharp; drawn after the shape, so a pebble without cuts is as it always was)
  if (cuts) {
    const planes = Array.from({ length: cuts }, () => { const a = R() * Math.PI * 2, e = (R() - 0.3) * 1.2, n = [Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e)]; return [n, 0.55 + 0.3 * R()]; });
    for (let i = 0; i < P.count; i++) {
      let x = P.getX(i), y = P.getY(i), z = P.getZ(i);
      for (const [n, d] of planes) { const t = x * n[0] + y * n[1] * 2 + z * n[2] - d; if (t > 0) { x -= t * n[0]; y -= t * n[1] / 2; z -= t * n[2]; } }
      P.setXYZ(i, x, y, z);
    }
    // (flat faces shade flat: no shared normals across an edge; the icosahedron has none to share)
    const flat = g.index ? g.toNonIndexed() : g; flat.computeVertexNormals(); return flat;
  }
  g.computeVertexNormals(); return g;
}
/** A twig: a bent, tapering stem with a side branch or two, along +x, its base at the origin. */
export function twigGeometry(seed, { length = 0.25, radius = 0.004 } = {}) {
  const R = seeded(seed), parts = [];
  const stem = (from, dir, len, r0, depth) => {
    const pts = []; let p = from.clone(); const d = dir.clone();
    for (let i = 0; i <= 5; i++) { pts.push(p.clone()); d.add(new THREE.Vector3((R() - 0.5) * 0.35, (R() - 0.5) * 0.08, (R() - 0.5) * 0.35)).normalize(); p = p.clone().addScaledVector(d, len / 5); }
    const curve = new THREE.CatmullRomCurve3(pts), tube = new THREE.TubeGeometry(curve, 6, r0, 5, false);
    // (tapering to the tip)
    const Pt = tube.attributes.position; for (let i = 0; i < Pt.count; i++) { const seg = Math.floor(i / 6) / 6, c = curve.getPoint(Math.min(1, seg)), v = new THREE.Vector3(Pt.getX(i), Pt.getY(i), Pt.getZ(i)).sub(c).multiplyScalar(1 - 0.65 * seg); Pt.setXYZ(i, c.x + v.x, c.y + v.y, c.z + v.z); }
    parts.push(tube);
    if (depth < 1 && R() < 0.75) { const t = 0.3 + 0.4 * R(), at = curve.getPoint(t), side = new THREE.Vector3(d.z * (R() < 0.5 ? 1 : -1), 0, -d.x).add(d).normalize(); stem(at, side, len * (0.3 + 0.3 * R()), r0 * 0.6, depth + 1); }
  };
  stem(new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 0, 0), length, radius, 0);
  const geo = mergeAll(parts); geo.computeVertexNormals(); return geo;
}
/** A bark chip: a thin slab curled across its length (about 1 x 0.18 x 0.45). */
export function barkChipGeometry({ curl = 0.08 } = {}) {
  const geo = new THREE.BoxGeometry(1, 0.18, 0.45, 2, 1, 1), P = geo.attributes.position;
  for (let i = 0; i < P.count; i++) P.setY(i, P.getY(i) + curl * Math.sin(P.getX(i) * 3));
  geo.computeVertexNormals(); return geo;
}
function mergeAll(list) {
  let n = 0, m = 0; for (const g of list) { n += g.attributes.position.count; m += g.index.count; }
  const P = new Float32Array(n * 3), I = new Uint32Array(m); let o = 0, q = 0;
  for (const g of list) { P.set(g.attributes.position.array, o * 3); for (let i = 0; i < g.index.count; i++) I[q++] = g.index.array[i] + o; o += g.attributes.position.count; }
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(P, 3)); geo.setIndex(new THREE.BufferAttribute(I, 1)); return geo;
}

/** Pebbles: the instance's colour, varied a little over the surface by its own position. */
export function pebbleMaterial({ roughness = 0.86, grain = [14, 0.12, 0.95] } = {}) {
  const m = new THREE.MeshStandardNodeMaterial({ roughness, metalness: 0 });
  m.colorNode = vec3(mx_noise_float(positionLocal.mul(grain[0])).mul(grain[1]).add(grain[2]));
  return m;
}
/** Twigs, chips: a 'tone' instance attribute mixes dark to pale; grain [scale, amount, base] varies it over the surface. */
export function litterMaterial({ dark = [0.2, 0.17, 0.14], pale = [0.42, 0.39, 0.35], roughness = 0.9, grain = null } = {}) {
  const m = new THREE.MeshStandardNodeMaterial({ roughness });
  const c = mix(vec3(...dark), vec3(...pale), attribute('tone', 'float'));
  m.colorNode = grain ? c.mul(mx_noise_float(positionLocal.mul(grain[0])).mul(grain[1]).add(grain[2])) : c;
  return m;
}

/** Places evenly round a centre: radius [least, spread] (least + spread x u^bias). */
export function annulus({ centre = [0, 0], radius = [1, 15], bias = 0.5 } = {}) {
  return R => { const a = R() * Math.PI * 2, u = R(), r = radius[0] + (bias === 0.5 ? Math.sqrt(u) : bias === 1 ? u : u ** bias) * radius[1]; return [centre[0] + Math.cos(a) * r, centre[1] + Math.sin(a) * r]; };
}
/** Places near sources ({ x, z, radius }), `share` of the time; skip(source) the chance one is passed over; else `elsewhere`. */
export function aroundSources(sources, { share = 0.8, spread = [0.2, 1.1], drift = [0, 0], skip = null, elsewhere = null } = {}) {
  if (!Array.isArray(sources) || !sources.length) throw new Error('aroundSources: sources must be a non-empty list of { x, z, radius }');
  return R => {
    if (R() < share) {
      const s = sources[Math.floor(R() * sources.length)], sk = skip ? skip(s) : 0;
      if (sk > 0 && R() < sk) return null;
      const a = R() * Math.PI * 2, d = s.radius * (spread[0] + spread[1] * R());
      return [s.x + Math.cos(a) * d + drift[0] * R() * s.radius, s.z + Math.sin(a) * d + drift[1] * R() * s.radius];
    }
    return elsewhere ? elsewhere(R) : null;
  };
}

export function scatterLitter({ heightAt, seed = 1, sets = [] } = {}) {
  if (typeof heightAt !== 'function') throw new Error('scatterLitter: heightAt(x, z) is required');
  if (!Array.isArray(sets) || sets.length > LITTER_LIMITS.sets) throw new Error(`scatterLitter: sets must be a list of at most ${LITTER_LIMITS.sets}`);
  const R = seeded(seed), group = new THREE.Group(); group.name = 'litter';
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s3 = new THREE.Vector3(), p3 = new THREE.Vector3(), col = new THREE.Color();
  const meshes = [], counts = {};
  for (const [si, set] of sets.entries()) {
    const name = set.name ?? `litter-${si}`, V = set.variants ?? 1, count = set.count ?? 100, tries = set.tries ?? count * 10;
    if (!(Number.isInteger(V) && V >= 1 && V <= LITTER_LIMITS.variants)) throw new Error(`scatterLitter: ${name}: variants must be 1 to ${LITTER_LIMITS.variants}`);
    if (!(Number.isInteger(count) && count >= 0 && count <= LITTER_LIMITS.count)) throw new Error(`scatterLitter: ${name}: count must be 0 to ${LITTER_LIMITS.count}`);
    if (!(Number.isInteger(tries) && tries >= 0 && tries <= LITTER_LIMITS.tries)) throw new Error(`scatterLitter: ${name}: tries must be 0 to ${LITTER_LIMITS.tries}`);
    if (typeof set.geometry !== 'function' || typeof set.place !== 'function') throw new Error(`scatterLitter: ${name}: geometry(variant) and place(random) are required`);
    const palette = set.palette ? checkPalette(set.palette, `scatterLitter: ${name}`) : null, cum = [];
    if (palette) { let c = 0; for (const p of palette) cum.push(c += p.share); }
    const size = set.size ?? [1, 0], sink = set.sink ?? null, lift = set.lift ?? 0, tilt = set.tilt ?? [0, 0], turn = set.turn ?? Math.PI * 2, shade = set.shade ?? [0.85, 0.25], varnish = set.varnish ?? 0.15, jitter = set.jitter ?? null;
    const material = set.material ?? (palette ? pebbleMaterial() : litterMaterial());
    counts[name] = 0;
    for (let v = 0; v < V; v++) {
      const geo = set.geometry(v), tone = palette ? null : new Float32Array(count);
      if (tone) geo.setAttribute('tone', new THREE.InstancedBufferAttribute(tone, 1));
      const mesh = new THREE.InstancedMesh(geo, material, count);
      let n = 0;
      for (let t = 0; t < tries && n < count; t++) {
        const at = set.place(R, t); if (!at) continue;
        const [x, z] = at;
        if (set.exclude?.(x, z)) continue;
        if (set.keep && R() > set.keep(x, z)) continue;
        const sc = draw(size, R), y = sink ? heightAt(x, z) - sc * draw(sink, R) : heightAt(x, z) + lift;
        const ex = tilt[0] ? (R() - 0.5) * tilt[0] : 0, yaw = R() * turn, ez = tilt[1] ? (R() - 0.5) * tilt[1] : 0;
        e.set(ex, yaw, ez); q.setFromEuler(e); s3.set(sc, sc, sc); p3.set(x, y, z);
        m4.compose(p3, q, s3); mesh.setMatrixAt(n, m4);
        if (palette) {
          const pick = R() * cum[cum.length - 1], kind = Math.max(0, cum.findIndex(c => pick <= c)), K = palette[kind], ca = K.from, cb = K.to, w = R();
          col.setRGB(lin(ca[0] * (1 - w) + cb[0] * w), lin(ca[1] * (1 - w) + cb[1] * w), lin(ca[2] * (1 - w) + cb[2] * w)).multiplyScalar((shade[0] + shade[1] * R()) * (1 - varnish * (K.varnish ?? 0)));
          if (jitter) { const sv = 1 + (jitter.saturation ?? 0) * (2 * R() - 1), l = 0.2126 * col.r + 0.7152 * col.g + 0.0722 * col.b; col.setRGB(Math.max(0, l + (col.r - l) * sv), Math.max(0, l + (col.g - l) * sv), Math.max(0, l + (col.b - l) * sv)); }
          mesh.setColorAt(n, col);
        } else tone[n] = set.tone ? set.tone(R) : R();
        n++;
      }
      mesh.count = n; mesh.castShadow = set.castShadow ?? true; mesh.receiveShadow = set.receiveShadow ?? true; mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.name = V > 1 ? `${name}-${v}` : name; group.add(mesh); meshes.push(mesh); counts[name] += n;
    }
  }
  return { group, meshes, counts };
}
