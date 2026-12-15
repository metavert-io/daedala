// Cascaded shadows for the sun (a DirectionalLight), for a page (three.js WebGPU; browser-safe: import from
// 'daedala/nodes/sunshadow'). One shadow map over a whole scene is coarse close up: a 2048 map over 32 m is 1.6 cm a
// texel, so a hat's brim, a face or a hand in a low sun shows the map's steps, and the depth bias such a map needs (a
// share of its depth range) lifts the shadows of small things off the ground. This keeps the light's own map for the far
// scene, as the page sets it up, and adds one or more small, sharp maps near the camera, each fitted to a slice of the view
// by depth:
//   - each near map is the bounding sphere of its slice (its size does not change as the camera turns), its box placed
//     on its own texel grid in the light's frame (its shadows do not crawl or swim as the camera moves);
//   - its depth bias and normal offset are numbers of its own texels, the depth bias scaled by the slope (a surface the
//     light grazes passes through more depth across a texel than one facing it), so a fine map gets a fine bias;
//   - a point takes the finest map that covers it, handed over to the next over the last part of its slice (each slice
//     starts that much early, so the next map covers the hand-over), and after the last slice to the light's own map,
//     which fades out at its edges instead of ending in a line;
//   - the light's own box is snapped to its texel grid too (snapBase), and may take the same slope-scaled bias (base).
// Every map is a three.js ShadowNode, so materials' receivedShadowPositionNode and receivedShadowNode, the renderer's
// shadow type and filter, and a shadow's radius and intensity work as with one map. Each near map is one more shadow pass:
// its cost is mostly the draws of whatever casts into it (and of casters that turn frustum culling off), so use as few as
// the views need; one 4096 map over the first 5 m is often enough.
//
//   const node = sunShadows(sun, { camera, splits: [5], mapSize: 4096 }); sun.shadow.shadowNode = node
//     splits (m): where each near map's slice ends, by depth from the camera (it starts where the last ended, less the
//       hand-over); blend (0..0.5): the share of a slice's end over which it hands over to the next (0.15; 0, a hard
//       hand-over: the shader's then starts a float32 step short of the slice's end, as smoothstep's edges may not meet);
//     mapSize (texels, a number or one per map: 2048); radius (texels: 1): the filter's;
//     bias, slopeBias, maxSlope, normalBias (texels of each map: 0.5, 1, 5, 1.25; a number or one per map): the depth bias
//       toward the light (bias + slopeBias x the tangent of the angle between the normal and the light, at most maxSlope)
//       and the offset along the surface's normal;
//     margin (m: 200): how far toward the light casters outside a map's box still cast into it (a low sun's long shadows);
//     baseEdge (texels: 24): the light's own map fades out over this much at its edges (0: a hard edge, as without);
//     snapBase (true): place the light's own box on its texel grid;
//     base ({ bias, slopeBias, normalBias } in its texels, or null): give the light's own map the slope-scaled bias too
//       (it replaces the shadow's bias and normalBias; null leaves them as the page set them);
//     active ((cascade, camera) => boolean): a map the test says can shadow nothing (say, a camera far above the ground)
//       is neither drawn nor used; debug: tint each map's share (red, green, blue, ...; the light's own map white)
//   node.cascades -> [{ light, shadow, near, far, handover, z, radius, texel, center, active }]: the near maps as last placed
//   node.update(camera): place the maps now (the node does this itself before each render that uses it)
//
// Plain JavaScript (what the node uses; for tests and for tools):
//   tangents(camera) -> { tanX, tanY }: the half-angles of a perspective camera's view
//   sliceSphere(near, far, tanX, tanY) -> { z, radius }: the smallest sphere round a slice of a symmetric frustum
//     between two depths (its centre z along the view; the same however the camera turns)
//   cascadeLayout({ near, splits, blend, tanX, tanY }) -> [{ near, far, handover, z, radius }]: the slices and spheres
//   lightFrame(lightPos, targetPos) -> THREE.Matrix4: the light's orientation, the same as its shadow camera's
//   snapToTexels(center, frame, texel, out) -> out: the centre moved onto the texel grid across the light
//   cascadeBias({ texel, range, bias, normalBias }) -> { bias, normalBias }: three.js's units (bias as a share of the
//     shadow camera's depth range, negative toward the light; normalBias in metres), without the slope
//   handoverStart(handover, far) -> the hand-over's start the shader takes: as given, or a float32 step under far where
//     the two would meet (smoothstep is undefined in WGSL when its edges meet)
import * as THREE from 'three/webgpu';
import { ShadowBaseNode, NodeUpdateType } from 'three/webgpu';
import { Fn, If, float, vec3, vec4, uniform, reference, min, max, sqrt, smoothstep, positionView, normalWorld, renderGroup, shadow, lightShadowMatrix, shadowPositionWorld } from 'three/tsl';

const UP = new THREE.Vector3(0, 1, 0);
const DEBUG_TINTS = [[1, 0.15, 0.15], [0.15, 1, 0.15], [0.15, 0.15, 1], [1, 1, 0.15], [1, 0.15, 1], [0.15, 1, 1]];

export function tangents(camera) {
  if (!camera?.isPerspectiveCamera) throw new Error('sunShadows: the camera must be a PerspectiveCamera');
  const tanY = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / (camera.zoom || 1);
  return { tanX: tanY * camera.aspect, tanY };
}

// The smallest sphere through a slice's eight corners. They lie on two circles round the view axis (radius depth * k,
// k = the corners' tangent), so the centre is on the axis: where it is as far from the near corners as from the far ones,
// or at the far plane's middle when the near corners are inside that sphere anyway (a wide view).
export function sliceSphere(near, far, tanX, tanY) {
  const k2 = tanX * tanX + tanY * tanY;
  const z = Math.min(far, ((far + near) * (1 + k2)) / 2);
  return { z, radius: Math.sqrt((far - z) ** 2 + far * far * k2) };
}

export function cascadeLayout({ near, splits, blend = 0.15, tanX, tanY }) {
  if (!Array.isArray(splits) || !splits.length) throw new Error('sunShadows: splits must be a list of depths (m)');
  const out = [];
  let start = near;
  for (let i = 0; i < splits.length; i++) {
    const far = splits[i];
    if (!(far > start)) throw new Error(`sunShadows: split ${i} (${far} m) must lie beyond ${start} m`);
    const handover = far * (1 - Math.max(0, Math.min(0.5, blend)));
    const { z, radius } = sliceSphere(start, far, tanX, tanY);
    out.push({ near: start, far, handover, z, radius });
    // (the next slice starts at this one's hand-over, so the next map covers it)
    start = Math.max(near, handover);
  }
  return out;
}

export function lightFrame(lightPos, targetPos, out = new THREE.Matrix4()) {
  // (Matrix4.lookAt, as Object3D.lookAt does it for a camera: the shadow camera's own axes)
  return out.lookAt(lightPos, targetPos, UP);
}

export function snapToTexels(center, frame, texel, out = new THREE.Vector3()) {
  // into the light's frame (a rotation: its inverse is its transpose), onto the grid across the light, and back
  const e = frame.elements;
  const x = center.x * e[0] + center.y * e[1] + center.z * e[2];
  const y = center.x * e[4] + center.y * e[5] + center.z * e[6];
  const z = center.x * e[8] + center.y * e[9] + center.z * e[10];
  const sx = Math.round(x / texel) * texel, sy = Math.round(y / texel) * texel;
  return out.set(e[0] * sx + e[4] * sy + e[8] * z, e[1] * sx + e[5] * sy + e[9] * z, e[2] * sx + e[6] * sy + e[10] * z);
}

export function cascadeBias({ texel, range, bias = 1, normalBias = 1.5 }) {
  return { bias: -(bias * texel) / range, normalBias: normalBias * texel };
}

const perMap = (v, i) => (Array.isArray(v) ? v[Math.min(i, v.length - 1)] : v);

// The hand-over's start as the shader takes it (a float32 uniform): smoothstep(from, to, depth) is undefined in WGSL when
// from >= to, so where the hand-over meets the slice's end (blend 0, or within a float32 of it) it starts at the largest
// float32 below the end's: a hard hand-over. Any other is as given.
const F32 = new Float32Array(1), U32 = new Uint32Array(F32.buffer);
export function handoverStart(handover, far) {
  if (Math.fround(handover) < Math.fround(far)) return handover;
  F32[0] = far; U32[0] -= 1;   // (far > 0: the next float32 down)
  return F32[0];
}

class CascadeLight extends THREE.Object3D {
  constructor() { super(); this.target = new THREE.Object3D(); this.castShadow = true; }
}

export class SunShadowNode extends ShadowBaseNode {
  static get type() { return 'SunShadowNode'; }

  constructor(light, { camera = null, splits = [5], blend = 0.15, mapSize = 2048, bias = 0.5, slopeBias = 1, maxSlope = 5, normalBias = 1.25, radius = 1, margin = 200, baseEdge = 24, snapBase = true, base = null, active = null, debug = false } = {}) {
    super(light);
    if (!light?.isDirectionalLight) throw new Error('sunShadows: the light must be a DirectionalLight');
    Object.assign(this, { camera, splits: [...splits], blend, mapSize, bias, slopeBias, maxSlope, normalBias, radius, margin, baseEdge, snapBase, base, active, debug });
    this.updateBeforeType = NodeUpdateType.RENDER;
    this.cascades = [];
    this._nodes = [];
    this._baseNode = null;
    this._U = null;
    this._baseU = null;
    this._t = { frame: new THREE.Matrix4(), lp: new THREE.Vector3(), tp: new THREE.Vector3(), dir: new THREE.Vector3(), snap: new THREE.Vector3(), pos: new THREE.Vector3(), fwd: new THREE.Vector3(), at: new THREE.Vector3() };
  }

  _init(builder) {
    if (!this.camera) this.camera = builder.camera;
    this.cascades = this.splits.map((_, i) => {
      const light = new CascadeLight(), s = this.light.shadow.clone();
      const size = perMap(this.mapSize, i);
      s.mapSize.set(size, size); s.radius = perMap(this.radius, i); s.camera.up.copy(UP);
      light.shadow = s;
      return { light, shadow: s, near: 0, far: 0, handover: 0, z: 0, radius: 0, texel: 0, center: new THREE.Vector3(), active: true };
    });
    // (the hand-over depths, the light's direction, and each map's texel as a share of its depth range, as uniforms for
    // every material)
    const u = v => uniform(v).setGroup(renderGroup);
    this._U = this.cascades.map(() => ({ from: u(0), to: u(0), on: u(1), texelDepth: u(0) }));
    this._dir = u(new THREE.Vector3(0, 1, 0));
    // the depth bias, slope-scaled: a surface the light grazes moves through more depth across a texel (and across the
    // filter's taps) than one facing it, by the tangent of the angle between its normal and the light
    const nl = normalWorld.dot(this._dir), tanNL = sqrt(max(nl.mul(nl).oneMinus(), 0)).div(max(nl, 0.02)).min(this.maxSlope);
    const slopeScaled = (texelDepth, bias, slope) => texelDepth.mul(tanNL.mul(slope).add(bias)).negate();
    this.cascades.forEach((c, i) => { c.shadow.biasNode = slopeScaled(this._U[i].texelDepth, perMap(this.bias, i), perMap(this.slopeBias, i)); });
    this._nodes = this.cascades.map(c => shadow(c.light, c.shadow));
    // (the light's own map, as it would have been without this node; with `base`, its biases in its own texels too)
    if (this.base) {
      const B = { bias: 0.5, slopeBias: 1, normalBias: 1, ...this.base };
      this._baseU = { texelDepth: u(0), B };
      this.light.shadow.biasNode = slopeScaled(this._baseU.texelDepth, B.bias, B.slopeBias);
    }
    this._baseNode = shadow(this.light, this.light.shadow);
    this.update(this.camera);
  }

  // place every near map for the camera, and the light's own box on its grid
  update(camera = this.camera) {
    if (!camera || !this.cascades.length) return;
    const L = this.light;
    L.updateMatrixWorld(); L.target.updateMatrixWorld();
    const T = this._t, lp = T.lp.setFromMatrixPosition(L.matrixWorld), tp = T.tp.setFromMatrixPosition(L.target.matrixWorld);
    const dir = T.dir.subVectors(lp, tp).normalize();
    this._dir?.value.copy(dir);
    const frame = lightFrame(lp, tp, T.frame);
    const sc = L.shadow.camera, baseTexel = (sc.right - sc.left) / L.shadow.mapSize.x;
    if (this._baseU && baseTexel > 0) {
      this._baseU.texelDepth.value = baseTexel / (sc.far - sc.near);
      L.shadow.normalBias = this._baseU.B.normalBias * baseTexel;
    }
    if (this.snapBase && L.castShadow) {
      // (the light's own box: its target moved across the light onto the grid, the light with it)
      const texel = baseTexel;
      if (texel > 0) {
        const snapped = snapToTexels(tp, frame, texel, T.snap);
        const d = snapped.sub(tp);
        L.target.position.add(d); L.position.add(d);
        L.updateMatrixWorld(); L.target.updateMatrixWorld();
      }
    }
    const { tanX, tanY } = tangents(camera);
    const layout = cascadeLayout({ near: camera.near, splits: this.splits, blend: this.blend, tanX, tanY });
    camera.updateMatrixWorld();
    const pos = T.pos.setFromMatrixPosition(camera.matrixWorld), fwd = camera.getWorldDirection(T.fwd);
    layout.forEach((s, i) => {
      const c = this.cascades[i], size = c.shadow.mapSize.x;
      Object.assign(c, s);
      c.texel = (2 * s.radius) / size;
      // (the box's centre on the view axis, moved onto the texel grid across the light; the light the radius and the margin
      // beyond it, the box as deep as the sphere and the margin)
      snapToTexels(T.at.copy(pos).addScaledVector(fwd, s.z), frame, c.texel, c.center);
      c.light.position.copy(c.center).addScaledVector(dir, s.radius + this.margin);
      c.light.target.position.copy(c.center);
      c.light.updateMatrixWorld(); c.light.target.updateMatrixWorld();
      const cam = c.shadow.camera, range = 2 * s.radius + this.margin;
      if (cam.right !== s.radius || cam.far !== range) {
        Object.assign(cam, { left: -s.radius, right: s.radius, top: s.radius, bottom: -s.radius, near: 0, far: range });
        cam.updateProjectionMatrix();
      }
      const b = cascadeBias({ texel: c.texel, range, bias: perMap(this.bias, i), normalBias: perMap(this.normalBias, i) });
      c.shadow.bias = b.bias; c.shadow.normalBias = b.normalBias;
      this._U[i].from.value = handoverStart(s.handover, s.far); this._U[i].to.value = s.far; this._U[i].texelDepth.value = c.texel / range;
      // (a map with nothing it could shadow, by the caller's test, is not drawn and not used)
      c.active = this.active ? !!this.active(c, camera) : true;
      this._U[i].on.value = c.active ? 1 : 0; c.shadow.autoUpdate = c.active;
    });
  }

  setup(builder) {
    if (this._baseNode === null) this._init(builder);
    const transmitted = builder.renderer.shadowMap.transmitted === true;
    const type = transmitted || this.debug ? 'vec3' : 'float';
    return Fn(() => {
      this.setupShadowPosition(builder);
      const depth = positionView.z.negate();
      const p = vec4(shadowPositionWorld, 1);
      // how far inside a map's box a point is, as 0 at its edge to 1 a few texels in
      const inside = (light, texels) => {
        const uv = lightShadowMatrix(light).mul(p).xy, e = min(min(uv.x, uv.y), min(uv.x.oneMinus(), uv.y.oneMinus()));
        return smoothstep(0, float(texels).div(reference('mapSize', 'vec2', light.shadow).setGroup(renderGroup).x), e);
      };
      const acc = (type === 'vec3' ? vec3(0) : float(0)).toVar('sunShadow'), rem = float(1).toVar('sunShadowLeft');
      const take = (w, node, tint) => {
        If(w.greaterThan(0).and(rem.greaterThan(1e-4)), () => {
          const s = tint ? node.mul(vec3(...tint)) : node;
          acc.addAssign(s.mul(rem.mul(w)));
          rem.mulAssign(w.oneMinus());
        });
      };
      this.cascades.forEach((c, i) => {
        const U = this._U[i];
        const w = smoothstep(U.from, U.to, depth).oneMinus().mul(inside(c.light, 3)).mul(U.on).toVar(`sunShadowW${i}`);
        take(w, this._nodes[i], this.debug ? DEBUG_TINTS[i % DEBUG_TINTS.length] : null);
      });
      const wb = (this.baseEdge > 0 ? inside(this.light, this.baseEdge) : float(1)).toVar('sunShadowWBase');
      take(wb, this._baseNode, this.debug ? [1, 1, 1] : null);
      // (where no map covers, the light is unshadowed, as outside a single map)
      return acc.add(rem);
    })();
  }

  updateBefore(frame) {
    this.update(this.camera ?? frame.camera);
  }

  build(builder) {
    // (registered before the shadow nodes, so its updateBefore places the maps before they are drawn)
    builder.addSequentialNode(this);
    return super.build(builder);
  }

  dispose() {
    for (const n of this._nodes) n.dispose();
    this._baseNode?.dispose();
    // (the light's own shadow back as the page set it, but for the normal offset last given)
    if (this._baseU) this.light.shadow.biasNode = null;
    this._nodes = []; this.cascades = []; this._baseNode = null; this._U = null; this._baseU = null;
    super.dispose();
  }
}

export const sunShadows = (light, options) => new SunShadowNode(light, options);
