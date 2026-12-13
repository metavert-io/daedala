// Ropes drawn in a page (three.js WebGPU; browser-safe: import from 'daedala/nodes/rope'): every segment of every line of a
// rope solver (daedala/solvers/rope) as a short tube built in the vertex shader from the solver's nodes (a Catmull-Rom
// through them, so the rope is smooth between nodes), all in one draw. The sheath is braided: two families of carriers
// spiralling round the rope at the braid's angle, two over two under (a twill), each carrier in its model's colours and
// shaded across its own width, so a rope reads as a rope from a metre away. Rime grows out of it as a vane into the wind
// (its length from the solver, feathered), snow sits on its top, and where the line is buried it thins away into the snow.
// Nothing is uploaded while the ropes are still: update() sends only the lines that moved, or whose rime and snow changed.
//
// createRopeView(rope, { sides (7), rings (4 per segment), feather (0..1: rime's roughness) }) -> { mesh, update(force),
//   setLines([on per line]) (only those drawn: far lines cost nothing; the list is sent only when it changes), U: { rimeColor,
//   snowColor }, segments, drawn, bytes (last upload) }
import * as THREE from 'three/webgpu';
import { Fn, float, int, vec3, vec4, attribute, instancedArray, instanceIndex, uniform, uniformArray, normalize, cross, dot, mix, max, min, abs, clamp, select, smoothstep, sin, cos, fract, floor, pow, varying, transformNormalToView, mx_noise_float } from 'three/tsl';
import { ROPE_MODELS } from '../solvers/rope.js';

const MODEL_KEYS = Object.keys(ROPE_MODELS);

export function createRopeView(rope, { sides = 7, rings = 4, feather = 0.6 } = {}) {
  const n = rope.nodes;
  // per node: position and length along its rope; rime's direction and thickness; snow, burial
  const posA = new Float32Array(n * 4), rimeA = new Float32Array(n * 4), snowA = new Float32Array(n * 4);
  const pos = instancedArray(posA, 'vec4').toReadOnly(), rime = instancedArray(rimeA, 'vec4').toReadOnly(), snow = instancedArray(snowA, 'vec4').toReadOnly();
  // per segment: its first node, the line's first and last nodes, the model
  const segs = [];
  for (const L of rope.lines) for (let k = 0; k + 1 < L.count; k++) segs.push(L.first + k, L.first, L.first + L.count - 1, MODEL_KEYS.indexOf(L.model));
  const seg = instancedArray(Float32Array.from(segs), 'vec4').toReadOnly();
  const S = segs.length / 4;
  // the draw list: which segments are drawn (by line: setLines), so far lines cost nothing; sent only when it changes
  const lineSegs = []; { let k = 0; for (const L of rope.lines) { lineSegs.push([k, L.count - 1]); k += L.count - 1; } }
  const listA = new Float32Array(S), list = instancedArray(listA, 'float').toReadOnly();
  for (let k = 0; k < S; k++) listA[k] = k;
  // per model: radius, the braid's carriers and pitch (m per turn of one carrier), its two colours and the accent pattern
  const models = MODEL_KEYS.map(k => ROPE_MODELS[k]);
  const radius = uniformArray(models.map(m => m.diameter / 2), 'float');
  const pitch = uniformArray(models.map(m => Math.PI * m.diameter / Math.tan(m.sheath.angle * Math.PI / 180)), 'float');
  const carriers = uniformArray(models.map(m => m.sheath.carriers / 2), 'float');
  const colA = uniformArray(models.map(m => new THREE.Color(...m.sheath.colors[0])), 'color');
  const colB = uniformArray(models.map(m => new THREE.Color(...(m.sheath.colors[1] ?? m.sheath.colors[0]))), 'color');
  // accent: every `len` carriers, the first `acc` take the second colour (from the model's pattern)
  const acc = uniformArray(models.map(m => m.sheath.pattern.filter(x => x > 0).length), 'float');
  const len = uniformArray(models.map(m => m.sheath.pattern.length), 'float');
  const U = { rimeColor: uniform(new THREE.Color(0.86, 0.9, 0.95)), snowColor: uniform(new THREE.Color(0.93, 0.95, 0.98)), feather: uniform(feather) };

  // the template: rings x sides around one segment
  const P = [], tu = [], ta = [], idx = [];
  for (let r = 0; r <= rings; r++) for (let s = 0; s <= sides; s++) { P.push(0, 0, 0); tu.push(r / rings); ta.push(s / sides); }
  for (let r = 0; r < rings; r++) for (let s = 0; s < sides; s++) { const a = r * (sides + 1) + s, b = a + 1, c = a + sides + 1, d = c + 1; idx.push(a, c, b, b, c, d); }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  geometry.setAttribute('ropeU', new THREE.Float32BufferAttribute(tu, 1));
  geometry.setAttribute('ropeA', new THREE.Float32BufferAttribute(ta, 1));
  geometry.setIndex(idx);

  const sg = seg.element(int(list.element(instanceIndex))), k = int(sg.x), first = int(sg.y), last = int(sg.z), model = int(sg.w);
  const node = j => pos.element(j.clamp(first, last));
  const t = attribute('ropeU', 'float'), A = attribute('ropeA', 'float');
  const q0 = node(k.sub(1)), q1 = node(k), q2 = node(k.add(1)), q3 = node(k.add(2));
  const p0 = q0.xyz, p1 = q1.xyz, p2 = q2.xyz, p3 = q3.xyz;
  // Catmull-Rom (uniform) through the nodes; ends extended straight on by the clamping above
  const t2 = t.mul(t), a2 = p0.mul(2).sub(p1.mul(5)).add(p2.mul(4)).sub(p3), a3 = p1.mul(3).sub(p0).sub(p2.mul(3)).add(p3);
  const centre = p1.mul(2).add(p2.sub(p0).mul(t)).add(a2.mul(t2)).add(a3.mul(t2.mul(t))).mul(0.5);
  const tangent = normalize(p2.sub(p0).add(a2.mul(t.mul(2))).add(a3.mul(t2.mul(3))).add(vec3(1e-6, 0, 0)));
  // a frame round the rope from the world's up (from x where the rope runs near vertical), blended so it never flips
  const vert = smoothstep(0.85, 0.98, abs(tangent.y)), ref = normalize(mix(vec3(0, 1, 0), vec3(1, 0, 0), vert));
  const side = normalize(cross(tangent, ref)), upish = cross(side, tangent);
  const th = A.mul(Math.PI * 2), out = side.mul(cos(th)).add(upish.mul(sin(th)));
  // along: metres along the rope (for the braid)
  const along = mix(q1.w, q2.w, t);
  // rime and snow, interpolated along the segment
  const r1 = rime.element(k.clamp(first, last)), r2 = rime.element(k.add(1).clamp(first, last));
  const s1 = snow.element(k.clamp(first, last)), s2 = snow.element(k.add(1).clamp(first, last));
  const rimeDir = normalize(mix(r1.xyz, r2.xyz, t).add(vec3(0, 1e-4, 0))), rimeT = mix(r1.w, r2.w, t);
  const snowC = mix(s1.x, s2.x, t), buried = mix(s1.y, s2.y, t);
  // the vane: rime out on the windward side (feathered: uneven along the rope and round it)
  // feathers: rime grows as crowded flakes and needles into the wind, so its edge is ragged along the rope (a few
  // centimetres apart, a finer comb between) and round it, the long ones leaning downwind of the rope's line
  const n1 = mx_noise_float(vec3(along.mul(38), th.mul(1.7), float(k).mul(0.7))), n2 = mx_noise_float(vec3(along.mul(140), th.mul(5.1), 3.3));
  const face = max(dot(out, rimeDir), 0), feath = max(float(1).sub(U.feather.mul(0.6)).add(U.feather.mul(n1.mul(0.9).add(n2.mul(0.45)).add(0.5))), 0.15);
  const vane = rimeT.mul(pow(face, 1.6)).mul(feath).add(rimeT.mul(0.12).mul(smoothstep(0.0, 0.004, rimeT)));
  // the snow: a sleeve on top, thickest straight up
  const cap = snowC.mul(pow(max(dot(out, vec3(0, 1, 0)), 0), 1.4));
  const r0 = radius.element(model).mul(float(1).sub(smoothstep(0.2, 0.95, buried)));
  const position = centre.add(out.mul(r0.add(vane).add(cap)));
  // (the vane's sides face across: lean its normal toward the wind's line a little)
  const normal = normalize(out.add(rimeDir.mul(vane.mul(8).min(0.6))));

  // the sheath: two families of carriers at the braid's angle, two over two under
  const vAlong = varying(along, 'vRopeAlong'), vA = varying(A, 'vRopeA'), vModel = varying(float(model), 'vRopeModel');
  const vRime = varying(min(rimeT.mul(face).mul(260).add(smoothstep(0.0005, 0.004, rimeT).mul(0.35)), 1), 'vRopeRime');
  const vSnow = varying(min(cap.mul(400), 1), 'vRopeSnow');
  const colorNode = Fn(() => {
    const m = int(vModel), Nc = carriers.element(m), pc = pitch.element(m);
    const u1 = fract(vA.add(vAlong.div(pc))).mul(Nc), u2 = fract(vA.sub(vAlong.div(pc))).mul(Nc);
    const i1 = floor(u1), i2 = floor(u2), f1 = fract(u1), f2 = fract(u2);
    // which family lies on top here: a twill (2 over, 2 under)
    const over = fract(floor(i1.add(i2).mul(0.5)).mul(0.5)).greaterThan(0.25);
    const ci = select(over, i1, i2), cf = select(over, f1, f2);
    const L = len.element(m), accent = fract(ci.div(L)).mul(L).lessThan(acc.element(m));
    const base = select(accent, colB.element(m), colA.element(m));
    // each carrier rounded across its width (darker in the grooves), its fibres a little uneven
    const groove = float(0.55).add(float(0.45).mul(sin(cf.mul(Math.PI))));
    const fibre = float(0.92).add(mx_noise_float(vec3(vAlong.mul(180), vA.mul(40), ci)).mul(0.08));
    const sheath = base.mul(groove).mul(fibre);
    const rimeShade = U.rimeColor.mul(float(0.78).add(mx_noise_float(vec3(vAlong.mul(140), vA.mul(14), 1.7)).mul(0.22)));
    return mix(mix(sheath, rimeShade, vRime), U.snowColor, vSnow);
  })();

  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.82, metalness: 0 });
  material.positionNode = position;
  material.normalNode = transformNormalToView(normal);
  material.colorNode = colorNode;
  material.roughnessNode = mix(float(0.78), float(0.95), max(vRime, vSnow));
  const mesh = new THREE.Mesh(geometry, material);
  mesh.count = S; mesh.frustumCulled = false; mesh.castShadow = true; mesh.receiveShadow = true; mesh.name = 'ropes';

  // uploads: only what changed since the last one (per line: positions if it moved, rime and snow if they grew)
  const lastPos = new Float32Array(n * 3).fill(NaN), lastState = new Float32Array(n * 4).fill(NaN);
  let bytes = 0;
  function update(force = false) {
    bytes = 0;
    const rp = rope.positions, st = rope.state, rd = rope.rimeDir;
    const bP = pos.value, bR = rime.value, bS = snow.value;
    let dirtyP = false, dirtyS = false;
    if (force) { bP.clearUpdateRanges(); bR.clearUpdateRanges(); bS.clearUpdateRanges(); }
    else { bP.clearUpdateRanges(); bR.clearUpdateRanges(); bS.clearUpdateRanges(); }
    for (const L of rope.lines) {
      let moved = force, grew = force;
      for (let i = L.first; i < L.first + L.count && !(moved && grew); i++) {
        if (!moved && (rp[i * 3] !== lastPos[i * 3] || rp[i * 3 + 1] !== lastPos[i * 3 + 1] || rp[i * 3 + 2] !== lastPos[i * 3 + 2])) moved = true;
        if (!grew && (st[i * 4] !== lastState[i * 4] || st[i * 4 + 1] !== lastState[i * 4 + 1] || st[i * 4 + 2] !== lastState[i * 4 + 2])) grew = true;
      }
      if (moved) {
        for (let i = L.first; i < L.first + L.count; i++) { posA[i * 4] = rp[i * 3]; posA[i * 4 + 1] = rp[i * 3 + 1]; posA[i * 4 + 2] = rp[i * 3 + 2]; posA[i * 4 + 3] = st[i * 4 + 3]; lastPos[i * 3] = rp[i * 3]; lastPos[i * 3 + 1] = rp[i * 3 + 1]; lastPos[i * 3 + 2] = rp[i * 3 + 2]; }
        bP.addUpdateRange(L.first * 4, L.count * 4); dirtyP = true; bytes += L.count * 16;
      }
      if (grew) {
        for (let i = L.first; i < L.first + L.count; i++) {
          rimeA[i * 4] = rd[i * 3]; rimeA[i * 4 + 1] = rd[i * 3 + 1]; rimeA[i * 4 + 2] = rd[i * 3 + 2]; rimeA[i * 4 + 3] = st[i * 4];
          snowA[i * 4] = st[i * 4 + 1]; snowA[i * 4 + 1] = st[i * 4 + 2];
          for (let c = 0; c < 4; c++) lastState[i * 4 + c] = st[i * 4 + c];
        }
        bR.addUpdateRange(L.first * 4, L.count * 4); bS.addUpdateRange(L.first * 4, L.count * 4); dirtyS = true; bytes += L.count * 32;
      }
    }
    if (dirtyP) bP.needsUpdate = true;
    if (dirtyS) { bR.needsUpdate = true; bS.needsUpdate = true; }
    return bytes;
  }
  update(true);
  // which lines are drawn (an array of booleans, one per line): rebuilds the draw list when it changes
  let shown = '';
  function setLines(on) {
    const key = on.map(v => (v ? 1 : 0)).join('');
    if (key === shown) return false;
    shown = key; let n = 0;
    rope.lines.forEach((L, i) => { if (!on[i]) return; const [a, c] = lineSegs[i]; for (let j = 0; j < c; j++) listA[n++] = a + j; });
    mesh.count = n; mesh.visible = n > 0;
    list.value.clearUpdateRanges(); list.value.addUpdateRange(0, Math.max(1, n)); list.value.needsUpdate = true;
    bytes += n * 4;
    return true;
  }
  return { mesh, update, setLines, U, segments: S, get drawn() { return mesh.count; }, get bytes() { return bytes; } };
}
