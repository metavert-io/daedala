// Turned shapes: a profile revolved about the y axis (a bowl, a vase, a gather of hot glass on its pipe) as a small 2D field
// that rays can be traced through (daedala/nodes/glass) and that a simulation can rewrite every frame.
//
// Anything that keeps turning while it is soft stays close to round, so its shape is one curve through the wall, not a
// mesh: r and y along the glass, and its thickness. The field holds, over the (r, y) half plane:
//   distance: signed distance to the glass (negative inside), the outward normal there (r, y) and the curvature of the curve
//   coords:   where in the glass a point is: s (m along the wall from the axis), w (0 at the outer skin, 1 at the inner one;
//             in a solid, 0 at the skin and 1 at the deepest point), and the thickness there (m); s is the sum of the first and the last
//             number (a half float alone steps by an eighth of a millimetre at 20 cm, which a twisted pattern shows as level bands)
// Colour, canes and temperature are given in (turn, s, w), so they are carried by the glass itself and stay sharp however far
// it is stretched.
//
// wallProfile({ centre: [[r, y, thickness], ...], per }) -> profile: a vessel, from the axis out to its lip, by the middle of
//   its wall. The curve passes through every point (centripetal Catmull-Rom); the lip is a half round.
// wallProfile({ skins: [[r, y (outer), r, y (inner)], ...], per }) -> the same, by its two skins, point by point: for a wall that is not even on
//   both sides of its middle, a smooth floor over a foot ring say. s is then read off the inner skin, and w is the share of the way across.
// solidProfile({ outline: [[r, y], ...], per }) -> profile: a solid, by its outline from the axis at one end to the axis at
//   the other (or to a pipe's edge), the outline running with the glass on its left (counter-clockwise in r, y).
//   -> { surface, line, length, depth (the thickest), thin (the thinnest), bounds: { r, y0, y1 }, volume (m^3) }: plain arrays, no
//   GPU needed.
// viewFactors(profile, { radii, y, parts, rays }) -> Float64Array(radii.length * parts): how much of the view up from a level
//   surface at height y the shape's outer skin fills, `radii` (m) from its axis, split into `parts` equal stretches of its length.
//   Times pi and what each stretch gives out (cd/m^2), it is the light a hot piece throws on what it stands on (lux).
// createTurnedField(renderer, { res: [1024, 640], margin }) -> { distance, coords (Storage textures), U: { box, bounds,
//   length }, set(profile), bake() }: bake() redraws both textures from the profile last set.
import * as THREE from 'three/webgpu';
import { refuse } from './options.js';
import { Fn, If, Loop, float, floor, int, uint, vec2, vec4, uvec2, uniform, storage, instanceIndex, textureStore, clamp, dot, min, mix, normalize, select, sqrt } from 'three/tsl';

// ---------------------------------------------------------------- curves (CPU)

// centripetal Catmull-Rom through points of any dimension (the first `dim` numbers set the spacing). An end on the axis goes
// on as its own mirror image, so the turned shape is smooth there; any other end goes straight on.
function through(P, per, dim = 2, radii = [0]) {
  const past = (a, b) => (a[0] === 0 ? b.map((v, k) => (radii.includes(k) ? -v : v)) : a.map((v, k) => 2 * v - b[k]));
  const out = [], n = P.length, at = i => (i < 0 ? past(P[0], P[1]) : i >= n ? past(P[n - 1], P[n - 2]) : P[i]);
  const gap = (a, b) => { let s = 0; for (let k = 0; k < dim; k++) s += (a[k] - b[k]) ** 2; return Math.max(Math.sqrt(Math.sqrt(s)), 1e-9); };
  for (let i = 0; i < n - 1; i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)], t1 = gap(a, b), t2 = t1 + gap(b, c), t3 = t2 + gap(c, d);
    for (let k = 0; k < per; k++) {
      const t = t1 + (t2 - t1) * k / per, L = (p, q, x0, x1) => p.map((v, j) => (v * (x1 - t) + q[j] * (t - x0)) / (x1 - x0));
      const A1 = L(a, b, 0, t1), A2 = L(b, c, t1, t2), A3 = L(c, d, t2, t3);
      out.push(L(L(A1, A2, 0, t2), L(A2, A3, t1, t3), t1, t2));
    }
  }
  out.push([...P[n - 1]]);
  return out;
}

// a polyline of the skin -> segments with smooth normals (to the right of its direction: outward) and curvature
function skin(loop, ends) {
  const M = loop.length, N = [], K = new Float64Array(M);
  for (let i = 0; i < M; i++) {
    if (ends && i === 0) { N.push(ends[0]); continue; }
    if (ends && i === M - 1) { N.push(ends[1]); continue; }
    const a = loop[Math.max(0, i - 1)], b = loop[Math.min(M - 1, i + 1)], x = b[0] - a[0], y = b[1] - a[1], l = Math.hypot(x, y) || 1;
    N.push([y / l, -x / l]);
  }
  for (let i = 0; i < M; i++) {
    const a = Math.max(0, i - 1), b = Math.min(M - 1, i + 1), l = Math.hypot(loop[b][0] - loop[a][0], loop[b][1] - loop[a][1]) || 1;
    K[i] = Math.hypot(N[b][0] - N[a][0], N[b][1] - N[a][1]) / l;
  }
  const seg = new Float32Array((M - 1) * 12);
  for (let i = 0; i < M - 1; i++) seg.set([...loop[i], ...N[i], ...loop[i + 1], ...N[i + 1], K[i], K[i + 1], 0, 0], i * 12);
  return seg;
}

function measure(loop) {
  let v = 0, r = 0, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < loop.length; i++) {
    const [a, b] = loop[i], [c, d] = loop[(i + 1) % loop.length];
    v += Math.PI / 3 * (d - b) * (a * a + a * c + c * c);   // a cone's slice, signed by which way it runs
    r = Math.max(r, a); y0 = Math.min(y0, b); y1 = Math.max(y1, b);
  }
  return { volume: Math.abs(v), bounds: { r, y0, y1 } };
}

// the half round at a lip, from the outer skin's end to the inner's: middle, outward across the wall, radius
const lipRound = (e, n, R, K = 32) => Array.from({ length: K - 1 }, (_, i) => { const a = Math.PI * (i + 1) / K, ca = Math.cos(a), sa = Math.sin(a); return [e[0] + R * (n[0] * ca - n[1] * sa), e[1] + R * (n[1] * ca + n[0] * sa)]; });

function twoSkins(skins, per) {
  if (!Array.isArray(skins) || skins.length < 3 || skins.some(p => p.length !== 4 || !p.every(Number.isFinite) || p[0] < 0 || p[2] < 0 || Math.hypot(p[0] - p[2], p[1] - p[3]) <= 0)) throw new Error('wallProfile: skins is [[r, y (outer), r, y (inner)], ...], at least three points, r >= 0, the two apart, in metres');
  if (skins[0][0] !== 0 || skins[0][2] !== 0) throw new Error('wallProfile: both skins start on the axis (r = 0)');
  const c = through(skins, per, 4, [0, 2]), N = c.length, out = c.map(p => [Math.max(0, p[0]), p[1]]), inn = c.map(p => [Math.max(0, p[2]), p[3]]), mid = c.map((_, i) => [(out[i][0] + inn[i][0]) / 2, (out[i][1] + inn[i][1]) / 2]), T = c.map((_, i) => Math.hypot(out[i][0] - inn[i][0], out[i][1] - inn[i][1])), S = [0];
  out[0][0] = inn[0][0] = 0; for (let i = 1; i < N; i++) S.push(S[i - 1] + Math.hypot(mid[i][0] - mid[i - 1][0], mid[i][1] - mid[i - 1][1]));
  // (of the lip's half round, half belongs to either skin: they meet at its crown, and so does what lies between them)
  const e = mid[N - 1], R = T[N - 1] / 2, loop = [...out, ...lipRound(e, [(out[N - 1][0] - e[0]) / R, (out[N - 1][1] - e[1]) / R], R), ...inn.slice().reverse()], line = new Float32Array((N - 1) * 8);
  for (let i = 0; i < N - 1; i++) line.set([...inn[i], S[i], T[i], ...inn[i + 1], S[i + 1], T[i + 1]], i * 8);
  return { kind: 'wall', outer: N - 1 + 16, surface: skin(loop, [[0, -1], [0, 1]]), line, length: S[N - 1], depth: Math.max(...T), thin: Math.min(...T), centre: mid.map((m, i) => [...m, T[i], S[i]]), ...measure(loop) };
}

export function wallProfile({ centre, skins, per = 24, ...rest }) {
  refuse('wallProfile', rest);
  if (!centre === !skins) throw new Error('wallProfile: give it the middle of its wall (centre) or its two skins (skins), one of them');
  if (skins) return twoSkins(skins, per);
  if (!Array.isArray(centre) || centre.length < 3 || centre.some(p => p.length !== 3 || !p.every(Number.isFinite) || p[0] < 0 || p[2] <= 0)) throw new Error('wallProfile: centre is [[r, y, thickness], ...], at least three points, r >= 0 and thickness > 0 in metres');
  if (centre[0][0] !== 0) throw new Error('wallProfile: the centre line starts on the axis (r = 0)');
  const c = through(centre, per), N = c.length, S = [0];
  for (let i = 1; i < N; i++) S.push(S[i - 1] + Math.hypot(c[i][0] - c[i - 1][0], c[i][1] - c[i - 1][1]));
  // across the wall, toward the outer skin (down at the axis)
  const across = c.map((_, i) => { if (i === 0) return [0, -1]; const a = c[i - 1], b = c[Math.min(N - 1, i + 1)], x = b[0] - a[0], y = b[1] - a[1], l = Math.hypot(x, y); return [y / l, -x / l]; });
  const loop = c.map((p, i) => [Math.max(0, p[0] + across[i][0] * p[2] / 2), p[1] + across[i][1] * p[2] / 2]);
  loop.push(...lipRound(c[N - 1], across[N - 1], c[N - 1][2] / 2));
  for (let i = N - 1; i >= 0; i--) loop.push([Math.max(0, c[i][0] - across[i][0] * c[i][2] / 2), c[i][1] - across[i][1] * c[i][2] / 2]);
  loop[0][0] = 0; loop[loop.length - 1][0] = 0;
  const line = new Float32Array((N - 1) * 8);
  for (let i = 0; i < N - 1; i++) line.set([c[i][0], c[i][1], S[i], c[i][2], c[i + 1][0], c[i + 1][1], S[i + 1], c[i + 1][2]], i * 8);
  return { kind: 'wall', surface: skin(loop, [[0, -1], [0, 1]]), line, length: S[N - 1], depth: Math.max(...c.map(p => p[2])), thin: Math.min(...c.map(p => p[2])), centre: c.map((p, i) => [...p, S[i]]), ...measure(loop) };
}

export function solidProfile({ outline, per = 24, ...rest }) {
  refuse('solidProfile', rest);
  if (!Array.isArray(outline) || outline.length < 3 || outline.some(p => p.length !== 2 || !p.every(Number.isFinite) || p[0] < 0)) throw new Error('solidProfile: outline is [[r, y], ...], at least three points, r >= 0, in metres');
  const loop = through(outline, per).map(p => [Math.max(0, p[0]), p[1]]), M = loop.length;
  if (outline[0][0] === 0) loop[0][0] = 0;
  if (outline[outline.length - 1][0] === 0) loop[M - 1][0] = 0;
  const on = i => loop[i][0] === 0, dir = i => (loop[i][1] < loop[M - 1 - i][1] ? [0, -1] : [0, 1]);
  const seg = skin(loop, null), S = [0];
  for (let i = 1; i < M; i++) S.push(S[i - 1] + Math.hypot(loop[i][0] - loop[i - 1][0], loop[i][1] - loop[i - 1][1]));
  if (on(0)) { const n = dir(0); seg[2] = n[0]; seg[3] = n[1]; }
  if (on(M - 1)) { const n = dir(M - 1), j = (M - 2) * 12; seg[j + 6] = n[0]; seg[j + 7] = n[1]; }
  const line = new Float32Array((M - 1) * 8);
  for (let i = 0; i < M - 1; i++) line.set([...loop[i], S[i], 0, ...loop[i + 1], S[i + 1], 0], i * 8);
  const m = measure(loop);
  return { kind: 'solid', surface: seg, line, length: S[M - 1], depth: m.bounds.r, thin: m.bounds.r / 10, ...m };
}

// Rays spread as a level surface takes light in, each followed to the first cone of the turned skin it meets.
export function viewFactors(profile, { radii, y = 0, parts = 12, rays = 512, ...rest }) {
  refuse('viewFactors', rest);
  const S = profile.surface, line = profile.line, M = line.length / 8, step = Math.max(1, Math.floor(M / 64)), cones = [], out = new Float64Array(radii.length * parts);
  for (let i = 0; i < M; i += step) {   // r = m + k h between two heights h over the surface; a flat ring has no k
    const j = Math.min(i + step, M) - 1, r0 = S[12 * i], h0 = S[12 * i + 1] - y, r1 = S[12 * j + 4], h1 = S[12 * j + 5] - y, flat = Math.abs(h1 - h0) < 1e-9, k = flat ? 0 : (r1 - r0) / (h1 - h0);
    cones.push({ flat, k, m: r0 - k * h0, h: h0, lo: Math.min(h0, h1), hi: Math.max(h0, h1), in: Math.min(r0, r1), out: Math.max(r0, r1), s: line[8 * i + 2], to: line[8 * j + 6] });
  }
  radii.forEach((x, n) => {
    for (let i = 0; i < rays; i++) {
      const u = (i + 0.5) / rays, turn = i * 2.399963229728653, w = Math.sqrt(u), dx = w * Math.cos(turn), dz = w * Math.sin(turn), dy = Math.sqrt(1 - u); let near = Infinity, at = 0;
      for (const c of cones) {
        const meet = t => { const h = t * dy, r = Math.hypot(x + t * dx, t * dz); if (t > 0 && t < near && (c.flat ? r >= c.in && r <= c.out : h >= c.lo && h <= c.hi && c.m + c.k * h >= 0)) { near = t; at = c.s + (c.to - c.s) * (c.flat ? 0.5 : (h - c.lo) / (c.hi - c.lo)); } };
        if (c.flat) { meet(c.h / dy); continue; }
        const A = w * w - (c.k * dy) ** 2, B = x * dx - c.m * c.k * dy, D = B * B - A * (x * x - c.m * c.m);
        if (D < 0) continue; if (Math.abs(A) < 1e-12) { meet(-(x * x - c.m * c.m) / (2 * B)); continue; }
        meet((-B - Math.sqrt(D)) / A); meet((-B + Math.sqrt(D)) / A);
      }
      if (near < Infinity) out[n * parts + Math.min(parts - 1, Math.floor(at / profile.length * parts))] += 1 / rays;
    }
  });
  return out;
}

// ---------------------------------------------------------------- the field (GPU)

export function createTurnedField(renderer, { res = [1024, 640], margin = 0.006, most = 4096, ...rest } = {}) {
  refuse('createTurnedField', rest);
  const [W, H] = res;
  const make = () => { const t = new THREE.StorageTexture(W, H); t.type = THREE.HalfFloatType; t.format = THREE.RGBAFormat; t.colorSpace = THREE.NoColorSpace; t.magFilter = t.minFilter = THREE.LinearFilter; t.generateMipmaps = false; return t; };
  const distance = make(), coords = make();
  const skinA = new THREE.StorageBufferAttribute(new Float32Array(most * 12), 4), lineA = new THREE.StorageBufferAttribute(new Float32Array(most * 8), 4);
  const skinB = storage(skinA, 'vec4', most * 3).toReadOnly(), lineB = storage(lineA, 'vec4', most * 2).toReadOnly();
  const U = {
    box: uniform(new THREE.Vector4()),                // the field's corner (r, y) and size (m)
    bounds: uniform(new THREE.Vector4()),             // the glass's r, lowest and highest y (m), and its depth
    length: uniform(1), thin: uniform(0.002), skins: uniform(0, 'int'), lines: uniform(0, 'int'), solid: uniform(0, 'int'), outer: uniform(0, 'int'), fine: uniform(4096),   // (outer: how many of the skin's pieces are its outer side, for a wall given by two skins)
  };
  const draw = Fn(() => {
    const id = uvec2(instanceIndex.mod(uint(W)), instanceIndex.div(uint(W)));
    const p = U.box.xy.add(vec2(id).add(0.5).div(vec2(W, H)).mul(U.box.zw)).toVar();
    const best = float(1e9).toVar(), n = vec2(0, 1).toVar(), k = float(0).toVar(), odd = int(0).toVar(), toOuter = float(1e9).toVar(), toInner = float(1e9).toVar();
    Loop({ start: int(0), end: U.skins, type: 'int', condition: '<' }, ({ i }) => {
      const a = skinB.element(i.mul(3)).toVar(), b = skinB.element(i.mul(3).add(1)).toVar(), c = skinB.element(i.mul(3).add(2));
      const e = b.xy.sub(a.xy).toVar(), q = p.sub(a.xy).toVar(), t = clamp(dot(q, e).div(dot(e, e).max(1e-16)), 0, 1).toVar(), v = q.sub(e.mul(t)), d2 = dot(v, v).toVar();
      If(d2.lessThan(best), () => { best.assign(d2); n.assign(mix(a.zw, b.zw, t)); k.assign(mix(c.x, c.y, t)); });
      If(i.lessThan(U.outer), () => { toOuter.assign(min(toOuter, d2)); }).Else(() => { toInner.assign(min(toInner, d2)); });
      // inside or out: how often the way outward (toward larger r) crosses the skin
      If(a.y.greaterThan(p.y).notEqual(b.y.greaterThan(p.y)), () => {
        If(a.x.add(p.y.sub(a.y).div(b.y.sub(a.y)).mul(e.x)).greaterThan(p.x), () => { odd.assign(int(1).sub(odd)); });
      });
    });
    const d = sqrt(best).mul(select(odd.equal(int(1)), float(-1), float(1)));
    textureStore(distance, id, vec4(d.mul(100), normalize(n), min(k, 4000).div(100))).toWriteOnly();
    const near = float(1e9).toVar(), sw = vec4(0).toVar();
    Loop({ start: int(0), end: U.lines, type: 'int', condition: '<' }, ({ i }) => {
      const a = lineB.element(i.mul(2)).toVar(), b = lineB.element(i.mul(2).add(1)).toVar();
      const e = b.xy.sub(a.xy).toVar(), q = p.sub(a.xy).toVar(), t = clamp(dot(q, e).div(dot(e, e).max(1e-16)), 0, 1).toVar(), v = q.sub(e.mul(t)).toVar(), d2 = dot(v, v).toVar();
      If(d2.lessThan(near), () => {
        near.assign(d2);
        const h = mix(a.w, b.w, t), out = normalize(vec2(e.y, e.x.negate()));
        sw.assign(vec4(mix(a.z, b.z, t), float(0.5).sub(dot(v, out).div(h.max(1e-6))), h, 0));
      });
    });
    const thick = sw.z.toVar();   // (the wall's own, by the line)
    // two skins: how far across from the outer to the inner one (a point past either is beyond 0 or 1, so the glass reads true right up to its skins)
    If(U.outer.greaterThan(int(0)), () => {
      const a = sqrt(toOuter).toVar(), b = sqrt(toInner).toVar(), h = a.add(b).max(1e-6).toVar();
      sw.assign(vec4(sw.x, a.div(h), h, 0)); If(d.greaterThan(0), () => { h.assign(thick.max(1e-6)); sw.assign(vec4(sw.x, select(b.lessThan(a), b.div(h).add(1), a.div(h).negate()), h, 0)); });
    });
    const s = sw.x.toVar(), coarse = floor(s.mul(U.fine)).div(U.fine).toVar(), both = select(U.solid.equal(int(1)), vec2(d.negate().div(U.bounds.w), U.bounds.w), sw.yz);
    textureStore(coords, id, vec4(coarse, both, s.sub(coarse))).toWriteOnly();
  })().compute(W * H);

  let current = null;
  return {
    distance, coords, U, res,
    get profile() { return current; },
    set(profile) {
      const ns = profile.surface.length / 12, nl = profile.line.length / 8;
      if (ns > most || nl > most) throw new Error(`createTurnedField: ${Math.max(ns, nl)} pieces; this field holds ${most} (its \`most\`)`);
      skinA.array.set(profile.surface); lineA.array.set(profile.line); skinA.needsUpdate = lineA.needsUpdate = true;
      const b = profile.bounds;
      U.box.value.set(0, b.y0 - margin, b.r + margin, b.y1 - b.y0 + 2 * margin); U.bounds.value.set(b.r, b.y0, b.y1, profile.depth);
      U.fine.value = 2048 / 2 ** Math.ceil(Math.log2(profile.length)); U.length.value = profile.length; U.thin.value = profile.thin; U.skins.value = ns; U.lines.value = nl; U.solid.value = profile.kind === 'solid' ? 1 : 0; U.outer.value = profile.outer ?? 0;
      current = profile;
      return this;
    },
    bake() { renderer.compute(draw); return this; },
    dispose() { distance.dispose(); coords.dispose(); },
  };
}
