// Drawing fire in a page (three.js WebGPU; browser-safe: import from 'daedala/nodes/fire').
// createFireVolume({ tex, origin, size, dx, steps, exposure }) draws a combustion grid's 3D texture (temperature, soot, burn
// rate, fuel): a ray marched from where the eye enters the box to where it leaves it or meets the scene's depth. The flame is
// where the gas burns and where soot is hot, coloured by Planck's law at three wavelengths (deep red at 800 K, orange at
// 1100 K, yellow-white from 1400 K); cooled soot is black smoke that hides what is behind it and scatters the ambient light
// and the fire's own light (U.lightPos, lightColor, lightPower); U.near (m) thins it next to the eye. The lookup is wobbled by noise a cell across and the soot
// broken up by finer noise, so the grid never shows. Returns { mesh, U, sync } (sync() after the grid moves).
// blackbodyChroma(T): the colour of a body glowing at T kelvin (largest channel 1). createFireSlice: one field on a plane,
// for looking inside. detailKeep(wavelength, pixel): how much of a noise detail of that wavelength to keep where a pixel
// covers `pixel` metres (1 when it spans four pixels or more, 0 under one and a half): the volume's sub-cell detail fades
// with distance instead of aliasing into a grey speckle on a fire seen from afar.
import * as THREE from 'three/webgpu';
import { Fn, If, Loop, Break, float, int, vec2, vec3, vec4, uniform, texture3D, positionWorld, cameraPosition, cameraNear, cameraFar, cameraViewMatrix, screenUV, viewportDepthTexture, perspectiveDepthToViewZ,
  normalize, dot, min, max, clamp, exp, mix, smoothstep, length, abs, hash, fract, sin, mx_noise_vec3, mx_noise_float, mx_fractal_noise_float, time, select, pow, log, step, screenCoordinate, frameId, cameraProjectionMatrix, screenSize } from 'three/tsl';

// how much of a detail of wavelength w (m) to keep where one pixel covers px metres
export const detailKeep = (w, px) => smoothstep(1.5, 4.0, float(w).div(max(px, 1e-6)));

// Planck's law, relative radiance at wavelength lambda (m) and temperature T (K)
const C2 = 0.014388;
const planck = (lambda, T) => float(1).div(exp(float(C2).div(T.mul(lambda))).sub(1)).mul(Math.pow(lambda * 1e6, -5));
// the colour of a glowing body at T (max channel 1)
export const blackbodyChroma = Fn(([T]) => {
  const c = vec3(planck(610e-9, T), planck(549e-9, T), planck(468e-9, T));
  return c.div(max(max(c.x, c.y), max(c.z, 1e-30)));
});

// tex: the solver's Storage3DTexture; origin: uniform vec3 (grid corner, world); size: [x, y, z] m
export function createFireVolume({ tex, origin, size, dx, steps = 72, exposure = 1.0 }) {
  const U = { exposure: uniform(exposure), smokeLight: uniform(new THREE.Color(0.02, 0.025, 0.035)), smokeAlbedo: uniform(0.22), density: uniform(1.0), emission: uniform(0.45), detail: uniform(1.0),
    lightPos: uniform(new THREE.Vector3(0, 10, 0)), lightColor: uniform(new THREE.Color(1.0, 0.45, 0.15)), lightPower: uniform(0),
    edge: uniform(Math.min(...size) * 0.18), near: uniform(0) };
  const sz = vec3(...size);
  const m = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, transparent: true, depthWrite: false, depthTest: false, fog: false });
  m.blending = THREE.CustomBlending; m.blendSrc = THREE.OneFactor; m.blendDst = THREE.OneMinusSrcAlphaFactor; m.blendSrcAlpha = THREE.OneFactor; m.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
  m.outputNode = Fn(() => {
    const ro = cameraPosition, rd = normalize(positionWorld.sub(cameraPosition));
    // the box: from the corner (origin) to origin + size
    const inv = vec3(1).div(rd), t0s = origin.sub(ro).mul(inv), t1s = origin.add(sz).sub(ro).mul(inv);
    const tmin = min(t0s, t1s), tmax = max(t0s, t1s);
    const tEnter = max(max(max(tmin.x, tmin.y), tmin.z), 0.0), tExit = min(min(tmax.x, tmax.y), tmax.z);
    // what is drawn in front: the ground, trees
    const d = viewportDepthTexture(screenUV).x, vz = perspectiveDepthToViewZ(d, cameraNear, cameraFar);
    const fwd = normalize(vec3(cameraViewMatrix[0].z, cameraViewMatrix[1].z, cameraViewMatrix[2].z)).negate();
    const tScene = vz.negate().div(max(dot(rd, fwd), 1e-4));
    const tEnd = min(tExit, tScene);
    const col = vec3(0).toVar(), trans = float(1).toVar();
    const pixK = float(2).div(cameraProjectionMatrix[1].y.mul(screenSize.y));   // (metres a pixel covers per metre away)
    If(tEnd.greaterThan(tEnter), () => {
      const n = float(steps), dt = tEnd.sub(tEnter).div(n).max(dx * 0.35).toVar();
      // the march starts at a different depth in each pixel, by white noise of the pixel and the frame (a hash of a sum along
      // the screen smeared the volume in diagonal streaks; interleaved gradient noise showed as a regular dotted grain up
      // close): step banding becomes a fine, irregular grain that changes every frame
      const sx = screenCoordinate.x, sy = screenCoordinate.y, fr = fract(time.mul(7.13)).mul(173.0);
      const jitter = fract(sin(sx.mul(12.9898).add(sy.mul(78.233)).add(fr)).mul(43758.5453));
      const t = tEnter.add(dt.mul(jitter)).toVar();
      Loop(int(steps), () => {
        If(t.greaterThan(tEnd).or(trans.lessThan(0.01)), () => { Break(); });
        const p = ro.add(rd.mul(t));
        // (what a pixel covers at this depth: the detail finer than a few pixels is let go, not aliased)
        const px = t.mul(pixK);
        // wobble the lookup by noise a cell or two across, drifting upward with the flames
        const wob = mx_noise_vec3(p.mul(1.0 / (dx * 3.0)).add(vec3(0, time.mul(-1.6), 0))).mul(dx * 1.4).mul(U.detail).mul(detailKeep(dx * 3.0, px));
        const uvw = p.add(wob).sub(origin).div(sz);
        const s = texture3D(tex, uvw);
        const T = max(s.x.mul(1000.0), 0), soot = max(s.y, 0), burn = max(s.z, 0);
        // fine breakup of soot and of the flame sheet
        const fine = mix(float(0.5), mx_noise_float(p.mul(1.0 / (dx * 0.9)).add(vec3(0, time.mul(-2.3), 0))).mul(0.5).add(0.5), detailKeep(dx * 0.9, px));
        // fading out toward the box's sides and top (the box follows the fire; its edges must never show as an edge in the
        // picture); the floor is the ground
        const q = p.sub(origin), toEdge = min(min(min(q.x, sz.x.sub(q.x)), min(q.z, sz.z.sub(q.z))), sz.y.sub(q.y));
        // (the smoke thinned within U.near metres of the eye, if set: walking into it beside a fire sees through it to the
        // flames, not a screen of fog; the burning gas itself is kept)
        const edge = smoothstep(0.0, U.edge, toEdge), nearK = smoothstep(U.near.mul(0.25), U.near.add(1e-4), t);
        const sootD = soot.mul(fine.mul(1.2).add(0.4)).mul(U.density).mul(edge).mul(nearK);
        // emission: soot glowing at its temperature, where the gas is burning or just has; brightness rises steeply with T
        const Tk = T.add(290.0);
        const hot = smoothstep(300.0, 1100.0, T);
        // where the gas is burning it shines (the flame sheet); soot glows while it is hot; once cool it is black smoke
        const emitter = burn.mul(2.5).mul(hot.mul(hot)).add(sootD.mul(6.0).mul(pow(hot, 4.0))).mul(fine.mul(0.8).add(0.6)).mul(edge);
        const E = blackbodyChroma(Tk).mul(emitter).mul(U.emission);
        const sigma = sootD.mul(4.0).mul(float(1).sub(hot.mul(0.85))).add(burn.mul(0.02));
        const a = exp(sigma.mul(dt).negate());
        // smoke scatters the ambient light, and the fire's light falling off from the flames
        const fl = U.lightPos.sub(p), fd = dot(fl, fl);
        const lit = vec3(U.smokeLight).add(vec3(U.lightColor).mul(U.lightPower).div(fd.add(9.0)));
        const S = lit.mul(U.smokeAlbedo).mul(sigma);
        col.addAssign(trans.mul(E.add(S)).mul(dt));
        trans.mulAssign(a);
        t.addAssign(dt);
      });
    });
    return vec4(col.mul(U.exposure), float(1).sub(trans));
  })();
  const box = new THREE.Mesh(new THREE.BoxGeometry(...size).translate(size[0] / 2, size[1] / 2, size[2] / 2), m);
  box.frustumCulled = false; box.renderOrder = 10;
  const sync = () => box.position.copy(origin.value);
  sync();
  return { mesh: box, U, sync };
}

// a debug slice through the grid (the x-y plane at its middle): one field as false colour
export function createFireSlice({ tex, origin, size, field = 'T' }) {
  const m = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, fog: false });
  const ch = { T: 'x', soot: 'y', burn: 'z', fuel: 'w' }[field], scale = { T: 0.7, soot: 2, burn: 0.5, fuel: 1 }[field];
  m.colorNode = Fn(() => {
    const p = positionWorld, uvw = p.sub(origin).div(vec3(...size));
    const v = texture3D(tex, uvw)[ch].mul(scale);
    return mix(mix(vec3(0, 0, 0.3), vec3(1, 0.2, 0), clamp(v, 0, 1)), vec3(1, 1, 0.6), clamp(v.sub(1), 0, 1));
  })();
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(size[0], size[1]).translate(size[0] / 2, size[1] / 2, size[2] / 2), m);
  plane.frustumCulled = false;
  return { mesh: plane, sync: () => plane.position.copy(origin.value) };
}
