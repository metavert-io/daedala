// Strands on the GPU: seaweed, kelp, eelgrass and seagrass meadows, soft corals' arms, streamers, grass. Each strand is a chain
// of nodes held at its root; each step its nodes move (Verlet) under gravity, or under water under their buoyancy and a drag
// toward the water's flow (a current, any field such as a flow solver's, plus the surge: the waves' to-and-fro near the
// bottom), or in the air a drag toward the wind; then the chain is made whole again from the root out (follow the leader: each
// node its segment's length from the one before, bent toward that one's direction by a stiffness, and springing back toward
// the strand's own rest direction by a restoring rate), kept out of solid shapes (a signed-distance function) and above the
// ground, where it lies with friction. So rockweed floats up and streams with the surge when the tide covers it and falls
// limp when the tide leaves it; seagrass stands up, leans into the current and sways with each wave. Written in three.js
// TSL: headless in Daedala, live in a page.
//
// createStrands(renderer, { roots: Float32Array (x, y, z per strand), dirs: Float32Array (each strand's starting direction),
// lengths: Float32Array, nodes (per strand, root included), gravity, buoyancy (m/s^2 up when under water: bladders, floats),
// drag (1/s toward the water's flow), airDrag (1/s toward the wind), stiffness (0..1), restore (1/s back toward the rest
// direction, under water), friction (0..1 kept per step on the ground), radius (m kept above the ground and off solids),
// level: (xz) => TSL water level, flow: (p, t) => TSL vec3, wind: (p, t) => TSL vec3, ground: (xz) => TSL height,
// sdf: { distance(p), normal(p) }, pushers: { count, at: (i) => TSL vec4 (x, y, z, radius) } (things moving through: a fish
// through an anemone's tentacles, a diver through kelp; each node kept outside each sphere), surge: { amplitude: [x, y, z] (m/s), period (s), wavelength (m, along the amplitude's
// direction) }, wetBand (m, default 0.05), surfaceDamping (1/s, default 6) }) -> { step(dt), readback(),
// buffers: { pos, rest }, count, nodes, U }
//
// At the surface a node does not flip between floating and falling: across wetBand (centred on the surface) its buoyancy,
// drags, stiffness and restoring blend from the water's to the air's, and its motion is damped by surfaceDamping (most at
// the surface itself), so strands awash in a lapping film or uncovered by a falling tide settle smoothly. On the ground a
// node keeps no speed into it or off it (it does not bounce), and only a share (friction) of its sliding.
import { Fn, Loop, If, float, int, vec3, vec4, instancedArray, instanceIndex, uniform, max, min, mix, select, normalize, length, clamp, hash, smoothstep, sin, cos, dot, cross, abs, attribute } from 'three/tsl';
import * as THREE from 'three/webgpu';

export function createStrands(renderer, o) {
  const S = o.roots.length / 3, M = o.nodes ?? 6;
  const init = new Float32Array(S * M * 4), rest = new Float32Array(S * 4);
  for (let s = 0; s < S; s++) {
    const L = o.lengths[s] / (M - 1), d = [o.dirs[s * 3], o.dirs[s * 3 + 1], o.dirs[s * 3 + 2]], dl = Math.hypot(...d) || 1;
    for (let k = 0; k < M; k++) for (let c = 0; c < 3; c++) init[(s * M + k) * 4 + c] = o.roots[s * 3 + c] + d[c] / dl * L * k;
    for (let k = 0; k < M; k++) init[(s * M + k) * 4 + 3] = L;   // w: the segment's rest length
    for (let c = 0; c < 3; c++) rest[s * 4 + c] = d[c] / dl;
  }
  const pos = instancedArray(init, 'vec4'), prev = instancedArray(Float32Array.from(init), 'vec4'), restDir = instancedArray(rest, 'vec4').toReadOnly();
  const sg = o.surge ?? { amplitude: [0, 0, 0], period: 8, wavelength: 60 };
  const amp = new THREE.Vector3(...sg.amplitude), ad = amp.length() > 0 ? amp.clone().normalize() : new THREE.Vector3(1, 0, 0);
  const U = { dt: uniform(1 / 60), time: uniform(0), gravity: uniform(o.gravity ?? 9.81), buoyancy: uniform(o.buoyancy ?? 3), drag: uniform(o.drag ?? 4), airDrag: uniform(o.airDrag ?? 0.6),
    stiffness: uniform(o.stiffness ?? 0.25), restore: uniform(o.restore ?? 0), friction: uniform(o.friction ?? 0.6), radius: uniform(o.radius ?? 0.01), wetBand: uniform(o.wetBand ?? 0.05), surfaceDamping: uniform(o.surfaceDamping ?? 6),
    surge: uniform(amp), surgeOmega: uniform(2 * Math.PI / (sg.period ?? 8)), surgeK: uniform(ad.multiplyScalar(2 * Math.PI / (sg.wavelength ?? 60))) };
  const level = o.level ?? (() => float(-1e9)), flow = o.flow ?? (() => vec3(0)), wind = o.wind ?? (() => vec3(0)), ground = o.ground ?? (() => float(-1e9)), sdf = o.sdf ?? null;
  // the water's motion at p: its flow and the surge, a travelling to-and-fro
  const water = p => flow(p, U.time).add(U.surge.mul(sin(U.time.mul(U.surgeOmega).sub(dot(U.surgeK, p)))));
  const update = Fn(() => {
    const base = int(instanceIndex).mul(M), rd = restDir.element(instanceIndex).xyz;
    const dir = rd.toVar(), last = pos.element(base).xyz.toVar();
    Loop({ start: 1, end: M }, ({ i }) => {
      const k = base.add(i), P = pos.element(k), Q = prev.element(k), p = P.xyz.toVar(), q = Q.xyz;
      const v = p.sub(q).div(U.dt), half = max(U.wetBand.mul(0.5), 1e-5), w = smoothstep(half.negate(), half, level(p.xz).sub(p.y));   // 1 under water, 0 in the air
      // under water: buoyant, dragged toward the water's motion (its flow and the surge); in the air: weighed down, dragged
      // toward the wind; blended across the surface's band, and damped most at the surface itself
      // (a whisper of a sideways push, different per strand, so a strand standing exactly upright still knows which way to fall)
      const nudge = vec3(hash(instanceIndex).sub(0.5), 0, hash(instanceIndex.add(7)).sub(0.5)).mul(0.3);
      const accW = vec3(0, U.buoyancy, 0).add(water(p).sub(v).mul(U.drag)), accA = vec3(0, U.gravity.negate(), 0).add(wind(p, U.time).sub(v).mul(U.airDrag));
      const acc = mix(accA, accW, w).sub(v.mul(U.surfaceDamping.mul(w.mul(float(1).sub(w)).mul(4)))).add(nudge);
      const np = p.add(p.sub(q).mul(0.995)).add(acc.mul(U.dt.mul(U.dt))).toVar();
      // the chain: this node its segment's length from the last, its direction bent a little toward the last segment's, and
      // (under water) back toward the strand's rest direction; stiffness and restore are rates (per second) that only hold a
      // strand's shape in the water; in the air it is limp
      const seg = normalize(np.sub(last)), keep = U.stiffness.mul(U.dt).mul(w), back = min(U.restore.mul(U.dt), 1).mul(w);
      const want = normalize(mix(mix(seg, dir, keep), rd, back));
      np.assign(last.add(want.mul(P.w)));
      // solids: never inside one (put back out to the radius, along its normal)
      if (sdf) { const d = sdf.distance(np); If(d.lessThan(U.radius), () => { np.addAssign(sdf.normal(np).mul(U.radius.sub(d))); }); }
      // things moving through: each node out of each pusher's sphere (the strand parts round it, and springs back after)
      if (o.pushers?.count) Loop(o.pushers.count, ({ i: j }) => { const q = o.pushers.at(j), dd = np.sub(q.xyz), dl = dd.length(); If(dl.lessThan(q.w).and(dl.greaterThan(1e-5)), () => { np.addAssign(dd.div(dl).mul(q.w.sub(dl))); }); });
      // the ground: never under it; lying on it, the node keeps only some of its sliding
      const g = ground(np.xz).add(U.radius), from = vec3(p).toVar();
      If(np.y.lessThan(g), () => {
        np.y.assign(g); np.x.assign(mix(p.x, np.x, U.friction)); np.z.assign(mix(p.z, np.z, U.friction));
        // (resting: the step's speed into the ground and back out is gone, so it does not bounce or creep up)
        from.assign(vec3(mix(np.x, p.x, U.friction), np.y, mix(np.z, p.z, U.friction)));
      });
      Q.assign(vec4(from, 0));
      P.assign(vec4(np, P.w));
      dir.assign(normalize(np.sub(last)));
      last.assign(np);
    });
  })().compute(S);
  // the tips' mean position, for recording (one thread sums them)
  const tips = instancedArray(1, 'vec4');
  const tipPass = Fn(() => { const sum = vec3(0).toVar(); Loop(S, ({ i }) => { sum.addAssign(pos.element(int(i).mul(M).add(M - 1)).xyz); }); tips.element(0).assign(vec4(sum.div(S), 0)); })().compute(1);
  return {
    count: S, nodes: M, U, buffers: { pos, rest: restDir },
    step(dt) { U.dt.value = dt; renderer.compute(update); U.time.value += dt; },
    recordTips: () => renderer.compute(tipPass), tips,
    async readback() { return new Float32Array(await renderer.getArrayBufferAsync(pos.value)).slice(0, S * M * 4); },
  };
}

// ribbons for drawing strands: a template mesh of nodes x 2 sides (x ribbons, crossed), drawn once per strand (mesh.count) with
// positionNode/normalNode built from the strand buffer: each node placed on its strand, the ribbon turned across it.
// strandRibbons(strands, { ribbons: 1 | 2, width: (t) => TSL width (t 0 at the root, 1 at the tip), twist }) ->
// { geometry, positionNode, normalNode (world), along (TSL 0..1), side, rib, tangent }. Set mesh.count = strands.count.
export function strandRibbons(strands, { ribbons = 1, width = t => float(0.01), up = [0, 1, 0] } = {}) {
  const M = strands.nodes, P = [], nodeA = [], sideA = [], ribA = [], idx = [];
  for (let rib = 0; rib < ribbons; rib++) {
    const b = P.length / 3;
    for (let k = 0; k < M; k++) for (const sd of [-1, 1]) { P.push(0, 0, 0); nodeA.push(k); sideA.push(sd); ribA.push(rib); }
    for (let k = 0; k + 1 < M; k++) { const a = b + k * 2; idx.push(a, a + 1, a + 3, a, a + 3, a + 2); }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); geometry.setAttribute('node', new THREE.Float32BufferAttribute(nodeA, 1));
  geometry.setAttribute('side', new THREE.Float32BufferAttribute(sideA, 1)); geometry.setAttribute('rib', new THREE.Float32BufferAttribute(ribA, 1)); geometry.setIndex(idx);
  const pos = strands.buffers.pos, node = attribute('node', 'float'), side = attribute('side', 'float'), rib = attribute('rib', 'float');
  const k = int(node), base = int(instanceIndex).mul(M), at = j => pos.element(base.add(j.clamp(0, M - 1))).xyz;
  const p = at(k), t = normalize(at(k.add(1)).sub(at(k.sub(1)))), upv = vec3(...up), ref = select(abs(dot(t, upv)).greaterThan(0.95), vec3(1, 0, 0), upv);
  const s1 = normalize(cross(t, ref)), s2 = normalize(cross(t, s1)), along = node.div(M - 1);
  const positionNode = p.add(select(rib.greaterThan(0.5), s2, s1).mul(side).mul(width(along)));
  const normalNode = select(rib.greaterThan(0.5), s1, s2);
  return { geometry, positionNode, normalNode, along, side, rib, tangent: t };
}

// tubes for drawing strands seen close (an anemone's tentacles a hand's breadth from the lens, where crossed ribbons look like
// blades): round in section, smooth along (rings between the nodes on a Catmull-Rom through them, so five nodes still make a
// curve), closed in a rounded tip (a half sphere of the tip's radius). Each ring's frame is turned from one fixed per strand
// (across its rest direction), so a ring never flips as the strand bends.
// strandTubes(strands, { sides (6), rings (along, 8), cap (rings in the tip, 2), width: (t) => TSL radius (t 0 root, 1 tip) })
// -> { geometry, positionNode, normalNode (world), along (TSL 0..1), around (TSL 0..1), tip (TSL 0..1 over the cap), tangent }.
// Set mesh.count = strands.count.
// strandTubePoint(strands, strand, u, around, width) -> { position, normal, along, tip, tangent }: the same surface as TSL in
// any pass (u 0..1 root to tip, 1..2 over the tip; around 0..1): to put something on a strand, or to test the tube.
export function strandTubes(strands, { sides = 6, rings = 8, cap = 2, width = t => float(0.005) } = {}) {
  const R = rings + cap, P = [], uA = [], aA = [], idx = [];
  for (let r = 0; r <= R; r++) for (let s = 0; s < sides; s++) { P.push(0, 0, 0); uA.push(r <= rings ? r / rings : 1 + (r - rings) / cap); aA.push(s / sides); }
  for (let r = 0; r < R; r++) for (let s = 0; s < sides; s++) { const a = r * sides + s, b = r * sides + (s + 1) % sides; idx.push(a, b, b + sides, a, b + sides, a + sides); }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); geometry.setAttribute('tubeU', new THREE.Float32BufferAttribute(uA, 1));
  geometry.setAttribute('tubeA', new THREE.Float32BufferAttribute(aA, 1)); geometry.setIndex(idx);
  const A = attribute('tubeA', 'float'), q = strandTubePoint(strands, instanceIndex, attribute('tubeU', 'float'), A, width);
  return { geometry, positionNode: q.position, normalNode: q.normal, along: q.along, around: A, tip: q.tip, tangent: q.tangent };
}

export function strandTubePoint(strands, strand, U, A, width = t => float(0.005)) {
  const M = strands.nodes, pos = strands.buffers.pos, rest = strands.buffers.rest;
  const base = int(strand).mul(M), at = j => pos.element(base.add(j.clamp(0, M - 1))).xyz;
  // where along: the segment k and how far into it; the curve through its nodes (the ends extended straight on)
  const along = min(U, 1), f = along.mul(M - 1), k = int(f.floor()).min(M - 2), t = f.sub(float(k));
  const p1 = at(k), p2 = at(k.add(1)), p0 = select(k.equal(0), p1.mul(2).sub(p2), at(k.sub(1))), p3 = select(k.equal(M - 2), p2.mul(2).sub(p1), at(k.add(2)));
  const a2 = p0.mul(2).sub(p1.mul(5)).add(p2.mul(4)).sub(p3), a3 = p1.mul(3).sub(p0).sub(p2.mul(3)).add(p3), t2 = t.mul(t);
  const c = p1.mul(2).add(p2.sub(p0).mul(t)).add(a2.mul(t2)).add(a3.mul(t2.mul(t))).mul(0.5);
  const tangent = normalize(p2.sub(p0).add(a2.mul(t.mul(2))).add(a3.mul(t2.mul(3))));
  // the frame: s1 across the strand (from a direction fixed per strand, square to its rest direction), s2 = tangent x s1
  const rd = rest.element(int(strand)).xyz, ref = normalize(cross(rd, select(abs(rd.y).greaterThan(0.9), vec3(1, 0, 0), vec3(0, 1, 0))));
  const s1 = normalize(cross(ref, tangent).add(cross(rd, tangent).mul(1e-3))), s2 = cross(tangent, s1);
  const th = A.mul(Math.PI * 2), out = s1.mul(cos(th)).add(s2.mul(sin(th)));
  // the tip: past the last ring, a quarter turn from the side over the end
  const tip = max(U.sub(1), 0), ph = tip.mul(Math.PI / 2), w = width(along);
  return { position: c.add(out.mul(w.mul(cos(ph)))).add(tangent.mul(w.mul(sin(ph)))), normal: normalize(out.mul(cos(ph)).add(tangent.mul(sin(ph)))), along, tip, tangent };
}
