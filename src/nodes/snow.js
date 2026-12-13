// Snow for pages, as three.js TSL: the look of lying snow, falling snow, blowing snow and soft cloud puffs (spindrift
// plumes, a banner cloud). All on the GPU; nothing is uploaded per frame but a few uniforms.
//
// snowShading({ position, normal, color, roughness, cover, depth, crust, slab, fresh, suncups, dirt, wind, glint, skyLight }) ->
//   { color, roughness, normal, emissive }: lying snow over whatever was there (cover 0..1 blends it in):
//   - fresh powder: bright, matte, soft lumps; wind crust: a touch greyer and glossier, with sastrugi (sharp wind-carved
//     ridges along the wind) and a polish; wind slab: smooth and chalky, with ripples across the wind and soft dunes;
//   - summer's old snow and firn (suncups 0..1): a honeycomb of cups half a metre across, greyer and yellower, dust (dirt
//     0..1) gathered on the cups' rims and in streaks; every relief faded where a pixel covers it (no aliasing);
//   - glints: tiny facets of ice, each a hashed cell of the surface (finer near the camera, none past a few hundred
//     metres, where they would alias) given its own polished facet normal, so the scene's own lighting flashes it where it
//     mirrors the sun into the eye, shadows included (crust glints more than powder);
//   - subsurface blue: light going into the snow and out again comes back blue (ice absorbs red); a faint blue
//     glow, more where the snow is deep, that shows in shadow.
// createSnowfall(renderer, { count, radius, height, windNode, groundNode }) -> { mesh, U: { rate (share falling 0..1),
//   fallSpeed, size, opacity, time, dt, cam }, step(dt, camPos) }: flakes in a box round the camera (wrapped as it moves,
//   so it never ends), carried by the wind and fluttering, (nodes(dt, cam): the step's compute nodes, to dispatch with others
//   in one renderer.compute call: each call has a CPU cost of its own) landing on the ground and starting again above; drawn as soft
//   discs stretched along their motion on screen (a 1/60 s exposure), bigger and fainter very near (out of focus).
// createDrift(renderer, { count, radius, windNode, groundNode, source: (xz) -> TSL vec2 (amount 0..1, lift m) }) -> the
//   same shape: blowing snow near the ground where `source` says snow is moving, streaming with the wind, over crests
//   into the lee (spindrift).
// createPuffs(renderer, { count, emit: (k, t) -> TSL { at, size, life }, windNode, sunDir, sunColor }) -> soft lit puffs
//   that grow, drift with the wind and fade: a banner cloud in a peak's lee, plumes of spindrift off a ridge.
import * as THREE from 'three/webgpu';
import {
  Fn, If, float, int, vec2, vec3, vec4, uniform, instancedArray, instanceIndex, attribute, uv, hash, floor, fract, abs, max, min,
  clamp, mix, smoothstep, normalize, length, dot, cross, reflect, pow, exp, sin, cos, sqrt, cameraPosition, positionWorld,
  mx_noise_float, mx_fractal_noise_float, mx_worley_noise_float, select, log, varying, floatBitsToUint, fwidth,
} from 'three/tsl';

/** A hash of a float (0..1), by its bits: three's hash() truncates a float to an integer first, so seeds between two
 *  integers all hash alike. */
export const hashf = x => hash(floatBitsToUint(float(x)));

const h3 = (p, s) => hashf(p.x.mul(127.1).add(p.y.mul(311.7)).add(p.z.mul(74.7)).add(s));

/** Lying snow over a surface (see the header). Every input is a TSL node; sun is the direction toward the sun. */
export function snowShading(o) {
  const p = o.position, n = normalize(o.normal), cover = clamp(o.cover ?? float(1), 0, 1);
  const crust = clamp(o.crust ?? float(0), 0, 1), slab = clamp(o.slab ?? float(0), 0, 1), fresh = clamp(o.fresh ?? float(1).sub(crust), 0, 1);
  const cups = clamp(o.suncups ?? float(0), 0, 1), dirt = clamp(o.dirt ?? float(0), 0, 1);
  const camD = length(p.sub(cameraPosition));
  const wind = o.wind ?? vec2(1, 0), wd = normalize(wind.add(vec2(1e-5, 0))), across = vec2(wd.y.negate(), wd.x);
  // (the pixel's footprint: each relief fades where a pixel covers a good part of it, so nothing aliases)
  const pix = max(length(fwidth(p)), 1e-4);
  const kOf = size => smoothstep(size * 0.6, size * 0.15, pix);
  // the surface's own relief (m), over the ground's plane: what the wind and the sun carve
  //   sastrugi: sharp ridges along the wind on wind crust, 0.3 to 2 m long, a few centimetres high, steep upwind
  //   ripples: across the wind on slab and crust, 8 to 10 cm apart, a few millimetres high
  //   drifts: soft dunes a few metres long, a decimetre high, on slab
  //   suncups: summer's cups in old snow and firn, 0.3 to 0.6 m across and up to 0.15 m deep, sharp-rimmed (a honeycomb)
  //   lumps: fresh powder's soft lumps
  const kS = kOf(0.12), kR = kOf(0.05), kD = kOf(1.5), kC = kOf(0.25), kL = kOf(0.4);
  const relief = (x, z) => {
    const a = x.mul(wd.x).add(z.mul(wd.y)), sd = x.mul(across.x).add(z.mul(across.y));
    // (sastrugi: two sizes of sharp-crested ridges along the wind, broken into lengths, a few centimetres high)
    // (long and straight along the wind (twenty times longer than wide), in patches where the crust is scoured; a steep head
    // upwind and a long tail: the noise read along the wind through a ramp)
    const sg = mx_noise_float(vec3(a.div(2.4), sd.div(0.12), 0.7)), sr = float(1).sub(abs(sg));
    const sg2 = mx_noise_float(vec3(a.div(0.9), sd.div(0.05), 3.9)), sr2 = float(1).sub(abs(sg2));
    const tail = fract(a.div(1.7).add(mx_noise_float(vec3(sd.div(0.4), 1.1, a.div(6))).mul(1.3)));
    const breakup = smoothstep(0.05, 0.45, mx_noise_float(vec3(a.div(5), sd.div(2.2), 2.3)));
    const sast = sr.mul(sr).mul(sr).mul(sr).mul(smoothstep(0.0, 0.15, tail).mul(float(1).sub(tail)).mul(1.4)).mul(breakup).mul(0.03).add(sr2.mul(sr2).mul(sr2).mul(0.005)).mul(crust).mul(kS);
    const rip = sin(a.div(0.085).add(mx_noise_float(vec3(a.div(0.6), sd.div(0.9), 4.1)).mul(3.5))).mul(0.004).mul(max(slab, crust.mul(0.6))).mul(kR);
    const dune = mx_noise_float(vec3(a.div(5.5), sd.div(2.2), 5.3)).mul(0.1).mul(slab.add(crust.mul(0.5))).mul(kD);
    // (round bowls with thin sharp rims: the cell distance eased so the bowl is flat-bottomed and steep near its rim; a
    // second, smaller set of cups breaks the honeycomb)
    const F1 = mx_worley_noise_float(vec2(x, z).div(0.45), 0.9), F2 = mx_worley_noise_float(vec2(x, z).div(0.21).add(17.3), 0.9);
    const bowl = f => smoothstep(0.08, 0.62, f).mul(smoothstep(0.08, 0.62, f));
    const cup = bowl(F1).mul(0.06).add(bowl(F2).mul(0.03)).mul(cups).mul(kC);
    const lump = mx_noise_float(vec3(x.div(0.7), z.div(0.7), 6.7)).mul(0.03).mul(fresh).mul(float(1).sub(cups)).mul(kL);
    return sast.add(rip).add(dune).add(cup).add(lump);
  };
  // (only near, and only where it shows: the relief's noises are the dearest part of a snow pixel)
  const near = smoothstep(140, 25, camD).mul(select(cover.greaterThan(0.01), float(1), float(0)));
  const nh = Fn(() => {
    const r = vec4(n, 0).toVar();
    If(near.greaterThan(0.001), () => {
      const e = max(pix, 0.006), hc = relief(p.x, p.z), hx = relief(p.x.add(e), p.z), hz = relief(p.x, p.z.add(e));
      const gx = hx.sub(hc).div(e).mul(near), gz = hz.sub(hc).div(e).mul(near);
      // (tipped into the normal in the ground's plane: snow lies on ground under about 55 deg)
      r.assign(vec4(normalize(n.sub(vec3(gx, 0, gz).mul(max(n.y, 0.25)))), hc));
    });
    return r;
  })();
  const ns = nh.xyz, h0 = nh.w;
  // albedo: powder near white, crust a touch grey-blue and darker in the hollows of its relief, summer firn greyer and
  // yellower with dust on the suncups' rims and in streaks
  const white = vec3(0.86, 0.88, 0.9), crusted = vec3(0.74, 0.77, 0.8), slabC = vec3(0.82, 0.84, 0.86), firnC = vec3(0.66, 0.655, 0.63);
  // (the dust: only where there are suncups and dirt to show)
  const dust = Fn(() => {
    const d = float(0).toVar();
    If(dirt.mul(cover).greaterThan(0.01), () => {
      const F1c = mx_worley_noise_float(vec2(p.x, p.z).div(0.45), 0.9);
      const rim = smoothstep(0.28, 0.5, F1c).mul(cups).mul(max(kC, 0.35));
      const streak = smoothstep(0.55, 0.85, mx_noise_float(vec3(p.x.div(1.5), p.z.div(9), 7.7)).mul(0.5).add(0.5));
      d.assign(clamp(dirt.mul(rim.mul(0.8).add(streak.mul(0.35)).add(0.18)), 0, 1));
    });
    return d;
  })();
  const base = mix(mix(mix(white, slabC, slab), crusted, crust), firnC, cups.mul(0.75)).mul(float(1).sub(clamp(h0.negate().mul(4), 0, 1).mul(0.05)));
  const baseD = mix(base, vec3(0.42, 0.37, 0.31), dust.mul(0.6));
  const rough = mix(mix(mix(float(0.82), float(0.7), slab), float(0.42), crust), float(0.6), cups);
  // glints: cells of the surface about a pixel apart (finer near), a few of them hold a tiny ice facet (a round spot a third
  // of the cell, at a random place in it) turned at random and polished, so the lighting itself flashes it where it mirrors
  // the sun into the eye (and only where the sun reaches); none far
  const cell = max(camD.mul(0.0016), 0.004), pc = p.div(cell), q = floor(pc);
  const spot = length(fract(pc).sub(vec3(h3(q, 5), h3(q, 6), h3(q, 7)).mul(0.5).add(0.25)));
  const facet = normalize(ns.add(vec3(h3(q, 1).sub(0.5), h3(q, 2).sub(0.5), h3(q, 3).sub(0.5)).mul(1.2)));
  const isGlint = smoothstep(0.988, 0.9885, h3(q, 4).mul(mix(float(1), float(1.004), crust))).mul(smoothstep(0.24, 0.12, spot)).mul(smoothstep(450, 60, camD)).mul(o.glint ?? float(1));
  // subsurface: a little blue light from within, more for deep snow
  const deep = clamp((o.depth ?? float(1)).div(0.6), 0, 1);
  const sub = vec3(0.12, 0.24, 0.42).mul(0.016).mul(deep).mul(cover);
  const color = mix(o.color, baseD, cover);
  const nOut = normalize(mix(ns, facet, isGlint)), rOut = mix(rough, float(0.04), isGlint);
  return {
    color, roughness: mix(o.roughness, rOut, cover), normal: normalize(mix(n, nOut, cover)),
    emissive: sub.mul(o.skyLight ?? float(1)),
  };
}

// ---- particles round the camera: shared drawing (soft discs stretched along their motion on screen)
function particleMesh(pos, vel, count, U, { tint = vec3(1), sizeOf, alphaOf, additive = false }) {
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending });
  // (storage buffers reach the vertex stage as instanced attributes: WebGPU will not bind writable storage there)
  const P = pos.toAttribute(), Vv = vel.toAttribute();
  const c = P.xyz, toCam = cameraPosition.sub(c), d = length(toCam), view = toCam.div(d);
  // motion on screen: the velocity across the line of sight times the exposure
  const vAcross = Vv.xyz.sub(view.mul(dot(Vv.xyz, view)));
  const sz = sizeOf(d, P, Vv);
  const blur = vAcross.mul(U.exposure), bl = length(blur);
  const up = select(bl.greaterThan(sz.mul(0.25)), blur.div(max(bl, 1e-6)), normalize(cross(view, vec3(1, 0, 0.0001))));
  const right = normalize(cross(view, up));
  const corner = uv().sub(0.5);
  m.positionNode = c.add(right.mul(corner.x.mul(sz))).add(up.mul(corner.y.mul(sz.add(bl))));
  const r = length(uv().sub(0.5).mul(2));
  // (per-particle values reach the fragments as varyings: instanceIndex is the vertex stage's)
  const a = smoothstep(1.0, 0.0, r).mul(varying(alphaOf(d, P, Vv).mul(sqrt(sz.div(sz.add(bl))))));
  m.colorNode = vec4(tint, 1);
  m.opacityNode = a;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), m);
  mesh.count = count; mesh.frustumCulled = false;
  return mesh;
}

/** Falling snow round the camera (see the header). */
export function createSnowfall(renderer, o = {}) {
  const N = o.count ?? 50000, R = o.radius ?? 14, H = o.height ?? 16;
  const U = {
    dt: uniform(1 / 60), time: uniform(0), cam: uniform(new THREE.Vector3()), rate: uniform(1), fallSpeed: uniform(o.fallSpeed ?? 1.0),
    size: uniform(o.size ?? 0.01), opacity: uniform(o.opacity ?? 0.9), exposure: uniform(1 / 60), focus: uniform(o.focus ?? 1.2), light: uniform(new THREE.Color(1, 1, 1)),
  };
  const pos = instancedArray(N, 'vec4'), vel = instancedArray(N, 'vec4');
  const rnd = (k, s) => hashf(float(k).mul(1.731).add(s));
  const init = Fn(() => {
    const k = instanceIndex;
    pos.element(k).assign(vec4(rnd(k, 1).sub(0.5).mul(2 * R), rnd(k, 2).sub(0.5).mul(H), rnd(k, 3).sub(0.5).mul(2 * R), rnd(k, 4)));
  })().compute(N);
  const update = Fn(() => {
    const k = instanceIndex, P = pos.element(k), seed = P.w;
    // each flake falls at its own speed (dendrites slower, compact ones faster) and flutters
    const vf = U.fallSpeed.mul(rnd(k, 5).mul(0.6).add(0.7));
    const ph = U.time.mul(rnd(k, 6).mul(2).add(1.5)).add(seed.mul(40));
    const flutter = vec3(sin(ph), 0, cos(ph.mul(1.3))).mul(0.35);
    const w = o.windNode ? o.windNode(P.xyz) : vec3(0);
    const v = w.mul(0.95).add(vec3(0, vf.negate(), 0)).add(flutter);
    P.xyz.addAssign(v.mul(U.dt));
    vel.element(k).assign(vec4(v, 0));
    // wrapped round the camera: leaving the box on one side, in on the other
    const rel = P.xyz.sub(U.cam).toVar();
    If(rel.x.greaterThan(R), () => { P.x.subAssign(2 * R); }); If(rel.x.lessThan(-R), () => { P.x.addAssign(2 * R); });
    If(rel.z.greaterThan(R), () => { P.z.subAssign(2 * R); }); If(rel.z.lessThan(-R), () => { P.z.addAssign(2 * R); });
    const ground = o.groundNode ? o.groundNode(P.xz) : float(-1e9);
    If(rel.y.lessThan(-H * 0.5).or(P.y.lessThan(ground)).or(rel.y.greaterThan(H * 0.5)), () => {
      // (back in at the box's top, anywhere across it; a little lower each time, so the flakes do not fall in sheets)
      const r2 = hashf(seed.add(U.time.mul(0.37)));
      P.assign(vec4(U.cam.x.add(r2.sub(0.5).mul(2 * R)), max(U.cam.y.add(hashf(r2.mul(3.1)).mul(H * 0.2).add(H * 0.3)), ground.add(0.5)), U.cam.z.add(hashf(r2.mul(91.7)).sub(0.5).mul(2 * R)), fract(seed.add(0.618))));
    });
  })().compute(N);
  renderer.compute(init);
  const active = k => smoothstep(U.rate.sub(0.02), U.rate, rnd(k, 7)).oneMinus();
  const mesh = particleMesh(pos, vel, N, U, {
    tint: vec3(1),
    // a flake a few mm across; near the lens it blurs into a bigger, fainter disc
    sizeOf: d => U.size.mul(rnd(instanceIndex, 8).add(0.5)).add(max(U.focus.sub(d), 0).mul(0.03)),
    alphaOf: d => U.opacity.mul(active(instanceIndex)).mul(smoothstep(R, R * 0.6, d)).mul(min(float(1), U.size.mul(2).div(U.size.add(max(U.focus.sub(d), 0).mul(0.03))))),
  });
  mesh.material.colorNode = vec4(U.light, 1);
  mesh.name = 'snowfall';
  const nodes = (dt, cam) => { U.dt.value = dt; U.time.value += dt; U.cam.value.copy(cam); return [update]; };
  return { mesh, U, buffers: { pos, vel }, nodes, step(dt, cam) { renderer.compute(nodes(dt, cam)); } };
}

/** Blowing snow near the ground where `source(xz)` says snow is moving (see the header). */
export function createDrift(renderer, o = {}) {
  const N = o.count ?? 30000, R = o.radius ?? 90;
  const U = {
    dt: uniform(1 / 60), time: uniform(0), cam: uniform(new THREE.Vector3()), amount: uniform(1), size: uniform(o.size ?? 0.35),
    opacity: uniform(o.opacity ?? 0.12), exposure: uniform(1 / 60), light: uniform(new THREE.Color(1, 1, 1)), life: uniform(o.life ?? 5),
  };
  const pos = instancedArray(N, 'vec4'), vel = instancedArray(N, 'vec4');   // pos.w: age 0..1 (>= 1 dead); vel.w: lifetime
  const rnd = (k, s) => hashf(float(k).mul(2.113).add(s));
  renderer.compute(Fn(() => { pos.element(instanceIndex).assign(vec4(0, -1e6, 0, rnd(instanceIndex, 1).add(1))); })().compute(N));
  const update = Fn(() => {
    const k = instanceIndex, P = pos.element(k), Vv = vel.element(k);
    If(P.w.greaterThanEqual(1), () => {
      // a new grain cloud: a random place round the camera, kept if snow is moving there (by its amount)
      const s = hashf(float(k).add(U.time.mul(13.1))), a = s.mul(6.2832), r = sqrt(hashf(s.mul(17.3))).mul(R);
      const xz = vec2(U.cam.x.add(cos(a).mul(r)), U.cam.z.add(sin(a).mul(r)));
      const src = o.source(xz), g = o.groundNode(xz);
      If(hashf(s.mul(5.9)).lessThan(src.x.mul(U.amount)), () => {
        const h = log(max(float(1).sub(hashf(s.mul(3.3))), 1e-3)).negate().mul(src.y);
        P.assign(vec4(xz.x, g.add(0.05).add(h), xz.y, 0));
        Vv.w.assign(U.life.mul(hashf(s.mul(7.7)).add(0.4)));
      });
    }).Else(() => {
      const w = o.windNode(P.xyz);
      const turb = vec3(sin(U.time.mul(3.1).add(float(k))), sin(U.time.mul(2.3).add(float(k).mul(1.7))).mul(0.6), cos(U.time.mul(2.7).add(float(k).mul(0.3)))).mul(length(w).mul(0.08));
      const v = w.add(turb).add(vec3(0, -0.25, 0));
      P.xyz.addAssign(v.mul(U.dt));
      const g = o.groundNode(P.xz);
      If(P.y.lessThan(g.add(0.03)), () => { P.y.assign(g.add(0.03)); });
      P.w.addAssign(U.dt.div(max(Vv.w, 0.1)));
      Vv.xyz.assign(v);
      If(length(P.xz.sub(U.cam.xz)).greaterThan(R * 1.3), () => { P.w.assign(1); });
    });
  })().compute(N);
  const mesh = particleMesh(pos, vel, N, U, {
    sizeOf: (d, P) => U.size.mul(P.w.mul(1.5).add(0.5)),
    alphaOf: (d, P) => U.opacity.mul(smoothstep(0, 0.15, P.w)).mul(smoothstep(1, 0.6, P.w)).mul(smoothstep(R, R * 0.7, d)).mul(select(P.w.lessThan(1), float(1), float(0))),
  });
  mesh.material.colorNode = vec4(U.light, 1);
  mesh.name = 'blowing-snow';
  const nodes = (dt, cam) => { U.dt.value = dt; U.time.value += dt; U.cam.value.copy(cam); return [update]; };
  return { mesh, U, buffers: { pos, vel }, nodes, step(dt, cam) { renderer.compute(nodes(dt, cam)); } };
}

/** Soft lit puffs that grow, drift with the wind and fade (see the header). emit(k, t) gives each new puff { at (vec3),
 *  size (m), life (s), chance (0..1) } as TSL. */
export function createPuffs(renderer, o) {
  const N = o.count ?? 256;
  const U = {
    dt: uniform(1 / 60), time: uniform(0), amount: uniform(1), opacity: uniform(o.opacity ?? 0.35), grow: uniform(o.grow ?? 2.5),
    sun: uniform(new THREE.Vector3(0, 1, 0)), sunColor: uniform(new THREE.Color(1, 1, 1)), sky: uniform(new THREE.Color(0.5, 0.6, 0.75)), exposure: uniform(0),
  };
  const pos = instancedArray(N, 'vec4'), vel = instancedArray(N, 'vec4');   // pos.w age 0..1; vel.xyz drift, vel.w size at birth
  const life = instancedArray(N, 'float');
  renderer.compute(Fn(() => { pos.element(instanceIndex).assign(vec4(0, -1e6, 0, hashf(float(instanceIndex)).add(1))); })().compute(N));
  const update = Fn(() => {
    const k = instanceIndex, P = pos.element(k), Vv = vel.element(k);
    If(P.w.greaterThanEqual(1), () => {
      const e = o.emit(k, U.time);
      If(hashf(float(k).add(U.time.mul(7.3))).lessThan(e.chance.mul(U.amount)), () => {
        P.assign(vec4(e.at, 0)); Vv.w.assign(e.size); life.element(k).assign(e.life);
      });
    }).Else(() => {
      const w = o.windNode(P.xyz);
      P.xyz.addAssign(w.mul(o.carry ?? 0.6).mul(U.dt));
      P.w.addAssign(U.dt.div(max(life.element(k), 0.1)));
    });
  })().compute(N);
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide });
  const P = pos.toAttribute(), Vv = vel.toAttribute();
  const size = Vv.w.mul(float(1).add(P.w.mul(U.grow)));
  // stretched along the wind as it shows on screen (streamers, a banner's streaks), round when the wind runs at the eye
  const c = P.xyz, view = normalize(cameraPosition.sub(c));
  const wv = o.windNode(c), wAcross = wv.sub(view.mul(dot(wv, view))), wl = length(wAcross);
  const along = select(wl.greaterThan(0.3), wAcross.div(max(wl, 1e-4)), normalize(cross(vec3(1, 0, 0), view)));
  const right = normalize(cross(view, along)), up = along;
  const stretch = float(1).add(float(o.stretch ?? 1).sub(1).mul(smoothstep(0.3, 4, wl)));
  const corner = uv().sub(0.5).mul(vec2(1, 1));
  // each puff turned by its own angle, so the soft shapes do not line up
  const ang = hashf(float(instanceIndex).mul(3.7)).mul(6.2832), ca = cos(ang), sa = sin(ang);
  const cx = corner.x.mul(ca).sub(corner.y.mul(sa)), cy = corner.x.mul(sa).add(corner.y.mul(ca));
  m.positionNode = c.add(right.mul(cx.mul(size))).add(up.mul(cy.mul(size).mul(stretch)));
  const r = length(corner.mul(2));
  const seedV = varying(float(instanceIndex).mul(0.37).add(P.w)), angV = varying(ang);
  const ca2 = cos(angV), sa2 = sin(angV), cx2 = corner.x.mul(ca2).sub(corner.y.mul(sa2)), cy2 = corner.x.mul(sa2).add(corner.y.mul(ca2));
  const fbm = mx_fractal_noise_float(vec3(cx2.mul(3), cy2.mul(3), seedV), 3, 2, 0.5);
  const dens = smoothstep(1.0, 0.2, r.add(fbm.mul(0.45)));
  // light: forward scattering toward the sun (a silver lining against it), the sky's blue in its shade
  const cosT = dot(view.negate(), U.sun), g2 = 0.6, hg = float(1 - g2 * g2).div(pow(float(1 + g2 * g2).sub(cosT.mul(2 * g2)), 1.5)).mul(0.25);
  // (a cloud in the sun is about as bright as sunlit snow, more toward the sun: multiple scattering keeps it white)
  // (white: many scatterings wash the sun's tint out of a cloud's body; its brightness is the sun's)
  const sunL = vec3(U.sunColor).dot(vec3(0.3333)), sunW = mix(vec3(sunL), vec3(U.sunColor), 0.35);
  const lightC = varying(sunW.mul(hg.mul(1.5).add(1.15)).add(vec3(U.sky).mul(1.2)));
  m.colorNode = vec4(lightC, 1);
  m.opacityNode = dens.mul(varying(U.opacity.mul(smoothstep(0, 0.12, P.w)).mul(smoothstep(1, 0.55, P.w)).mul(select(P.w.lessThan(1), float(1), float(0)))));
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), m);
  mesh.count = N; mesh.frustumCulled = false; mesh.name = o.name ?? 'puffs';
  const nodes = dt => { U.dt.value = dt; U.time.value += dt; return [update]; };
  return { mesh, U, buffers: { pos, vel }, nodes, step(dt) { renderer.compute(nodes(dt)); } };
}

/** Rime: ice feathers grown INTO the wind on whatever faces it (rock edges, ropes, anchors, a summit's cross), from
 *  supercooled cloud droplets freezing where they strike (Makkonen: growth = E w V, collection efficiency E, liquid water w,
 *  speed V). rimeShading({ position, normal, color, roughness, rime (thickness, m), wind (unit, toward) }) -> { color,
 *  roughness, normal, offset } where offset is how far to push the surface out along -wind (feathers grow upwind; add it to
 *  the position in a vertex stage): white, matte, layered in feathers that point into the wind. rimeThickness(rate,
 *  hours, facing) is the rule: rate kg/m^2/s on a surface square to the wind, rime about 300 kg/m^3 (soft rime 200, hard
 *  rime 600). */
export function rimeThickness(rate, hours, facing = 1, density = 300) { return rate * hours * 3600 * Math.max(0, facing) / density; }
export function rimeShading(o) {
  const p = o.position, n = normalize(o.normal), w = normalize(o.wind ?? vec3(1, 0, 0));
  const facing = clamp(dot(n, w.negate()), 0, 1);
  const t = clamp(o.rime ?? float(0), 0, 0.5);
  // feathers: long cells along the wind, a few cm across, stacked (their tips ragged)
  const along = dot(p, w), side = dot(p, normalize(cross(w, vec3(0, 1, 0)))), up = p.y;
  // (and clumps of them, a hand across, so it reads as rime from a few metres too)
  const feather = mx_noise_float(vec3(along.mul(9), side.mul(28), up.mul(28))).mul(0.5).add(0.5).mul(0.5)
    .add(mx_noise_float(vec3(along.mul(2.2), side.mul(6), up.mul(6))).mul(0.5).add(0.5).mul(0.5));
  const cover = smoothstep(0.0, 0.01, t.mul(facing.add(0.15)));
  const nf = normalize(n.add(w.negate().mul(0.6)).add(vec3(feather.sub(0.5), feather.sub(0.5).mul(0.5), feather.sub(0.5).negate()).mul(1.4)));
  return {
    color: mix(o.color, vec3(0.9, 0.92, 0.94).mul(feather.mul(0.12).add(0.9)), cover),
    roughness: mix(o.roughness, float(0.9), cover),
    normal: normalize(mix(n, nf, cover)),
    offset: w.negate().mul(t.mul(facing.add(0.1)).mul(feather.mul(1.2).add(0.4))),
  };
}
