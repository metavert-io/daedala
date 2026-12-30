// A piece of hot glass as rays see it: the section that daedala/solvers/hotglass works out (or a recording of it), as textures over the (r, y) half plane that
// daedala/nodes/glass traces light through. It can be rewritten every frame, so a piece can be watched while it is made.
//   distance: how far each point is from the nearest skin (negative inside), which way that skin faces, how sharply it bends: by a compute pass, exact
//   place:    where in the piece the glass there was at the start: s (m along the skin) and how far it has been turned (radians), each as a coarse and a fine
//             part, so that a colour or a cane laid on it stays sharp however far it is drawn out
//   body:     w (0 outer skin, 1 inner; below 0 for glass gathered later), metres per unit of w, degrees C, and how tightly it is wound: by how many radians it has been turned farther for every metre along the wall
// The last two are drawn: the mesh's own quads, filled in between their corners.
//
// createPieceField(renderer, { along, across, res: [640, 640], collar: { r, high, celsius }, tile: 16 }) -> { distance, place, body, U, profile, set(shape, { held, joined }), bake() }
//   tile: how many texels to a side of the squares that share a list of the skin near them (0: every texel looks at all of it, which takes longer; near the
//   skin both give the same, to the bit)
//   collar: while the piece is held by a pipe, the glass that laps the pipe's head (r: its radius, high: how far up it), which the solver leaves out
//   shape: { N, M, r, y, celsius, turn, s, w } as a piece's shape() gives it, node i * (M + 1) + j; held: its last row is on the pipe, not a lip
//   joined: [i, k]: rows i and k lie where two parts of the piece have run together, on the skin on either side of the seam, and the rows between them along that seam: there is glass on both sides of it, and no skin. (Without it, the seam is a skin of no width, not seen in
//   itself, but where it comes out, within a texel of the skin, it was told as the skin there, and faced any way: a row of dark dots)
// pieceProfile(shape, { held, collar, joined }) -> { surface, bounds, kind: 'piece', ... }: the outline alone, on the CPU
import * as THREE from 'three/webgpu';
import { refuse } from './options.js';
import { Fn, If, Loop, attribute, float, floor, int, uint, vec2, vec4, uvec2, uniform, storage, instanceIndex, textureStore, clamp, dot, min, mix, normalize, select, sqrt } from 'three/tsl';

// Which way the skin runs at a place, where the pieces before and after it are the steps [x0, y0] and [x1, y1]: as the parabola through all three places does there. (The mesh's rows are not equally far apart. Halfway between the two steps' own ways, as a centripetal curve goes, or along the chord from the one end to the other, it was up to three degrees off where
// one is twice as long as the other: a lip is a strong lens, and every line in the glass that was seen through one was broken into steps there.) not: where the one is many times as long as the other (UNLIKE: from here to there), or the skin turns by more than a smooth one does between two rows (TURNS, radians; both chosen), it is a seam or a corner, and there, 1, it goes as it did
const UNLIKE = [3, 6], TURNS = [0.35, 0.60], past = (v, [from, to]) => { const t = Math.min(Math.max((v - from) / (to - from), 0), 1); return t * t * (3 - 2 * t); };
const corner = (x0, y0, x1, y1, h, k) => Math.max(past(Math.max(h / k, k / h), UNLIKE), past(Math.abs(Math.atan2(x0 * y1 - y0 * x1, x0 * x1 + y0 * y1)), TURNS));
function heads(a, p, b) {
  const x0 = p[0] - a[0], y0 = p[1] - a[1], x1 = b[0] - p[0], y1 = b[1] - p[1], h = Math.hypot(x0, y0), k = Math.hypot(x1, y1); if (h < 1e-9 || k < 1e-9) return [x0 + x1, y0 + y1];
  const not = corner(x0, y0, x1, y1, h, k), u = k / h + (1 - k / h) * not, v = h / k + (1 - h / k) * not; return [x0 * u + x1 * v, y0 * u + y1 * v];
}

// a smooth curve through [r, y] points, `per` pieces to each: a centripetal Catmull-Rom (which makes no loop at a corner) that runs at each point as the parabola does there; mirrored at the axis where it starts there, and where it ends there
function smooth(P, per, mirror) {
  const n = P.length, past_ = (a, b) => [2 * a[0] - b[0], 2 * a[1] - b[1]], over = p => [-p[0], p[1]], at = i => (i < 0 ? (mirror ? over(P[-i]) : past_(P[0], P[1])) : i >= n ? (mirror && P[n - 1][0] === 0 ? over(P[2 * (n - 1) - i]) : past_(P[n - 1], P[n - 2])) : P[i]), out = [], far = (a, b) => Math.max(Math.hypot(a[0] - b[0], a[1] - b[1]), 1e-12);
  // (its speed at point i, for each metre of the piece before it and for each of the one after)
  const speed = P.map((p, i) => { const a = at(i - 1), b = at(i + 1), h = far(a, p), k = far(p, b), x0 = (p[0] - a[0]) / h, y0 = (p[1] - a[1]) / h, x1 = (b[0] - p[0]) / k, y1 = (b[1] - p[1]) / k, not = corner(x0, y0, x1, y1, h, k), g = Math.sqrt(h), l = Math.sqrt(k);
    return [x0 * k + x1 * h, y0 * k + y1 * h].map((v, e) => { const u = v / (h + k), c = [x0 + x1, y0 + y1][e] / (g + l); return [u + (c * l - u) * not, u + (c * g - u) * not]; }); });
  for (let i = 0; i < n - 1; i++) {
    const b = P[i], c = P[i + 1], d = far(b, c);
    for (let k = 0; k < per; k++) { const t = k / per, u = 1 - t, q = [0, 1].map(e => b[e] * u * u * (1 + 2 * t) + c[e] * t * t * (3 - 2 * t) + d * t * u * (speed[i][e][1] * u - speed[i + 1][e][0] * t)); q[0] = Math.max(q[0], 0); out.push(q); }
  }
  out.push([...P[n - 1]]); return out;
}

// How sharply the skin bends, evened out along it over two of the mesh's rows either way (1 4 6 4 1, twice). The curve is smooth in its direction, not in how that changes: at a row and
// halfway to the next the bend comes out by turns too high and too low, and what is mirrored was blurred so too, ring by ring. from, to: whether it starts, and ends, on the axis
function evened(bend, from, to) {
  const m = bend.length, at = (b, i) => (i < 0 ? b[from ? Math.min(-i, m - 1) : 0] : i >= m ? b[to ? Math.max(2 * (m - 1) - i, 0) : m - 1] : b[i]); let b = bend;
  for (let k = 0; k < 2; k++) { const was = b; b = was.map((x, i) => (6 * x + 4 * (at(was, i - 1) + at(was, i + 1)) + at(was, i - 2) + at(was, i + 2)) / 16); }
  return b;
}

// the rows the solver leaves out: the glass lapping the pipe's head, from the piece's last row up to where it thins to nothing on the steel
const COLLAR = 6;
function withCollar(shape, collar) {
  const { N, M } = shape, J = M + 1, K = COLLAR, z = { N: N + K, M }, last = N * J, R = collar.r, r0 = shape.r[last], y0 = shape.y[last], b = last - J;
  for (const f of ['r', 'y', 'celsius', 'turn', 's', 'w']) { z[f] = new Float64Array((N + K + 1) * J); z[f].set(shape[f].subarray ? shape[f].subarray(0, (N + 1) * J) : shape[f]); }
  // the outer skin goes on the way it was going and turns in to the steel: a cubic from its last row to the pipe
  let er = shape.r[last] - shape.r[b], ey = shape.y[last] - shape.y[b]; const l = Math.hypot(er, ey) || 1; er /= l; ey /= l; const H = collar.high, reach = 0.55 * H * (1 - 0.75 * Math.min(Math.max(er / 0.4, 0), 1)), p1 = [r0 + er * reach, y0 + Math.max(ey, 0.25) * reach], p3 = [R + 0.0002, y0 + H], p2 = [R + 0.0010, y0 + H * 0.88];
  for (let k = 1; k <= K; k++) {
    const t = k / K, u = 1 - t, o = [0, 1].map(e => u * u * u * [r0, y0][e] + 3 * u * u * t * p1[e] + 3 * u * t * t * p2[e] + t * t * t * p3[e]), i = [Math.min(R, shape.r[last + M] + (R - shape.r[last + M]) * Math.min(1, t * 4)), y0 + H * Math.max(0, t - 0.08) / 0.92 * 0.995];
    for (let j = 0; j <= M; j++) { const n = (N + k) * J + j, a = last + j, w = j / M; z.r[n] = o[0] + (i[0] - o[0]) * w; z.y[n] = o[1] + (i[1] - o[1]) * w; z.celsius[n] = shape.celsius[a] + (collar.celsius - shape.celsius[a]) * Math.min(1, t * 1.2); z.turn[n] = shape.turn[a]; z.s[n] = shape.s[a] + l * 0 + H * t; z.w[n] = shape.w[a]; }
  }
  return z;
}

export function pieceProfile(shape, { held = false, collar = null, per = 3, joined = null, ...rest } = {}) {
  refuse('pieceProfile', rest); if (joined && !(joined[0] >= 0 && joined[1] > joined[0] && joined[1] <= shape.N)) throw new Error(`pieceProfile: rows ${joined} cannot be joined in a piece of ${shape.N} rows`);
  const S = held && collar ? withCollar(shape, collar) : shape, { N, M, r, y } = S, J = M + 1, pt = n => [r[n], y[n]];
  const outer = Array.from({ length: N + 1 }, (_, i) => pt(i * J)), inner = Array.from({ length: N + 1 }, (_, i) => pt((N - i) * J + M)), end = Array.from({ length: M + 1 }, (_, j) => pt(N * J + j));
  outer[0][0] = 0; inner[N][0] = 0; if (joined) outer.splice(joined[0] + 1, joined[1] - joined[0] - 1);
  // (two rows may start from one place on the skin: what is laid on a piece ends where the piece's own begins. Between them the skin would have a stretch of no length, that heads nowhere and so bends by anything: all round there a ring of it was seen as if through ground glass)
  // (on either skin; each keeps its first and its last place, where the other parts of the outline begin)
  for (const L of [outer, inner]) for (let i = L.length - 1; i > 0; i--) if (Math.hypot(L[i][0] - L[i - 1][0], L[i][1] - L[i - 1][1]) < 1e-6) L.splice(i === L.length - 1 ? i - 1 : i, 1);
  // Where the piece is solid through to its middle, its rows' inner ends lie on the axis one after the other: there is glass on both sides of them, and no skin. The inner skin ends where it first
  // comes to the axis. (Told as a skin, that line made the glass beside it a wall as thin as it was near, and turned a hollow's floor down a corner, whose bend had it drawn half see-through there)
  const axis = inner.findIndex(p => p[0] < 1e-9); if (axis >= 0 && inner.slice(axis).every(p => p[0] < 1e-9)) { inner.length = axis + 1; inner[axis][0] = 0; }
  // a lip is one round edge; on the pipe the skin stops short, at a corner
  const runs = held ? [smooth(outer, per, true), end, smooth(inner.slice().reverse(), per, true).reverse()] : [(() => { const all = [...outer, ...end.slice(1, -1), ...inner], a = smooth(all, per, true); return a; })()];
  const segs = []; let hi = 0, y0 = Infinity, y1 = -Infinity;
  for (const L of runs) {
    const m = L.length, nor = L.map((p, i) => { const [x, z] = heads(L[Math.max(0, i - 1)], p, L[Math.min(m - 1, i + 1)]), l = Math.hypot(x, z) || 1; return [z / l, -x / l]; });
    // (on the axis the skin lies level, whichever way its first or last short piece slants)
    if (L[0][0] === 0) nor[0] = [0, -1]; if (L[m - 1][0] === 0) nor[m - 1] = [0, 1];
    const bend = L.map((_, i) => { const a = Math.max(0, i - 1), b = Math.min(m - 1, i + 1), l = Math.hypot(L[b][0] - L[a][0], L[b][1] - L[a][1]) || 1; return Math.hypot(nor[b][0] - nor[a][0], nor[b][1] - nor[a][1]) / l; });
    const even = evened(bend, L[0][0] === 0, L[m - 1][0] === 0);
    for (let i = 0; i < m - 1; i++) segs.push([...L[i], ...nor[i], ...L[i + 1], ...nor[i + 1], even[i], even[i + 1], 0, 0]);
    for (const p of L) { hi = Math.max(hi, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
  }
  let thin = Infinity, deep = 0; for (let i = 0; i <= N; i++) { const a = i * J, d = Math.hypot(r[a] - r[a + M], y[a] - y[a + M]); if (i < shape.N) thin = Math.min(thin, d); deep = Math.max(deep, d); }
  const surface = new Float32Array(segs.length * 12); segs.forEach((s, i) => surface.set(s, i * 12));
  return { kind: 'piece', surface, bounds: { r: hi, y0, y1 }, thin, depth: deep, drawn: S };
}

export function createPieceField(renderer, { along = 128, across = 10, res = [640, 640], margin = 0.006, collar = null, per = 3, tile = 16, ...rest } = {}) {
  refuse('createPieceField', rest); refuse('createPieceField: collar', collar, ['r', 'high', 'celsius']); if (collar) collar = { high: 0.015, celsius: 640, ...collar };
  const [W, H] = res, most = ((along + COLLAR) * 2 + across + 4) * per + 8;
  const store = () => { const t = new THREE.StorageTexture(W, H); t.type = THREE.HalfFloatType; t.format = THREE.RGBAFormat; t.colorSpace = THREE.NoColorSpace; t.magFilter = t.minFilter = THREE.LinearFilter; t.generateMipmaps = false; return t; };
  const target = () => { const t = new THREE.RenderTarget(W, H, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter, generateMipmaps: false }); t.texture.colorSpace = THREE.NoColorSpace; return t; };
  const distance = store(), placeT = target(), bodyT = target();
  const U = { box: uniform(new THREE.Vector4()), bounds: uniform(new THREE.Vector4()), thin: uniform(0.002), skins: uniform(0, 'int') };

  // ---- how far from the skin
  const skinA = new THREE.StorageBufferAttribute(new Float32Array(most * 12), 4), skinB = storage(skinA, 'vec4', most * 3).toReadOnly();
  const nearest = (i, p) => { const a = skinB.element(i.mul(3)).toVar(), b = skinB.element(i.mul(3).add(1)).toVar(), e = b.xy.sub(a.xy).toVar(), q = p.sub(a.xy).toVar(), t = clamp(dot(q, e).div(dot(e, e).max(1e-16)), 0, 1).toVar(), v = q.sub(e.mul(t)); return { a, b, e, t, d2: dot(v, v).toVar() }; };
  // (inside, a line out from the point crosses the outline an odd number of times)
  const crossed = ({ a, b, e }, p, odd) => If(a.y.greaterThan(p.y).notEqual(b.y.greaterThan(p.y)), () => { If(a.x.add(p.y.sub(a.y).div(b.y.sub(a.y)).mul(e.x)).greaterThan(p.x), () => { odd.assign(int(1).sub(odd)); }); });
  // The texels are taken in squares, `tile` to a side. For each square: is its middle inside, and which pieces of skin can be the nearest to any of its
  // texels (none farther from the middle than the nearest one and the square's width more). Where the skin passes near, that is exact; where there are too
  // many of them to list, all are tried. Farther off, where only a ray's next step is read, the distance is the least it can be, going by the square's middle
  const tw = tile ? Math.ceil(W / tile) : 0, th = tile ? Math.ceil(H / tile) : 0, ROOM = 61, slots = tw * th * (ROOM + 3), listA = tile ? new THREE.StorageBufferAttribute(new Uint32Array(slots), 1) : null, listB = tile ? storage(listA, 'uint', slots).toReadOnly() : null;
  const middle = at => U.box.xy.add(at.add(0.5).mul(tile).div(vec2(W, H)).mul(U.box.zw)), ALL = 0, NEAR = 1, FAR = 2;
  const sort = tile ? (() => { const out = storage(listA, 'uint', slots); return Fn(() => {
    const id = vec2(instanceIndex.mod(uint(tw)), instanceIndex.div(uint(tw))), p = middle(id).toVar(), best = float(1e9).toVar(), which = int(0).toVar(), odd = int(0).toVar(), n = int(0).toVar(), base = int(instanceIndex).mul(ROOM + 3).toVar();
    Loop({ start: int(0), end: U.skins, type: 'int', condition: '<' }, ({ i }) => { const o = nearest(i, p); If(o.d2.lessThan(best), () => { best.assign(o.d2); which.assign(i); }); crossed(o, p, odd); });
    const wide = U.box.zw.div(vec2(W, H)).mul(tile).length().mul(1.001).toVar(), near = sqrt(best).toVar(), far = near.add(wide).toVar(), kind = int(NEAR).toVar();
    If(near.greaterThan(wide), () => { kind.assign(FAR); n.assign(1); out.element(base.add(3)).assign(uint(which)); }).Else(() => {
      Loop({ start: int(0), end: U.skins, type: 'int', condition: '<' }, ({ i }) => { If(nearest(i, p).d2.lessThanEqual(far.mul(far)), () => { If(n.lessThan(ROOM), () => { out.element(base.add(3).add(n)).assign(uint(i)); }); n.addAssign(1); }); });
      If(n.greaterThan(ROOM), () => { kind.assign(ALL); });
    });
    out.element(base).assign(uint(n)); out.element(base.add(1)).assign(uint(odd)); out.element(base.add(2)).assign(uint(kind));
  })().compute(tw * th); })() : null;
  const draw = Fn(() => {
    const id = uvec2(instanceIndex.mod(uint(W)), instanceIndex.div(uint(W))), p = U.box.xy.add(vec2(id).add(0.5).div(vec2(W, H)).mul(U.box.zw)).toVar();
    const best = float(1e9).toVar(), n = vec2(0, 1).toVar(), k = float(0).toVar(), odd = int(0).toVar(), count = U.skins.toVar(), base = int(0).toVar(), kind = int(ALL).toVar(), c = vec2(0).toVar();
    if (tile) { const q = id.div(uint(tile)).toVar(); base.assign(int(q.y.mul(uint(tw)).add(q.x)).mul(ROOM + 3)); kind.assign(int(listB.element(base.add(2)))); If(kind.notEqual(ALL), () => { count.assign(int(listB.element(base))); odd.assign(int(listB.element(base.add(1)))); c.assign(middle(vec2(q))); }); }
    Loop({ start: int(0), end: count, type: 'int', condition: '<' }, ({ i: j }) => {
      const i = j.toVar(); if (tile) If(kind.notEqual(ALL), () => { i.assign(int(listB.element(base.add(3).add(j)))); });
      const o = nearest(i, p), { a, b, t, d2 } = o, bend = skinB.element(i.mul(3).add(2));
      If(d2.lessThan(best), () => { best.assign(d2); n.assign(mix(a.zw, b.zw, t)); k.assign(mix(bend.x, bend.y, t)); });
      // (inside as its square's middle is, unless the way from there crosses the skin)
      const left = (u, v, w) => v.x.sub(u.x).mul(w.y.sub(u.y)).sub(v.y.sub(u.y).mul(w.x.sub(u.x))).greaterThan(0);
      if (tile) If(kind.equal(ALL), () => { crossed(o, p, odd); }).ElseIf(kind.equal(NEAR), () => { If(left(a.xy, b.xy, c).notEqual(left(a.xy, b.xy, p)).and(left(c, p, a.xy).notEqual(left(c, p, b.xy))), () => { odd.assign(int(1).sub(odd)); }); }); else crossed(o, p, odd);
    });
    const d = sqrt(best).toVar(); if (tile) If(kind.equal(FAR), () => { d.assign(sqrt(nearest(int(listB.element(base.add(3))), c).d2).sub(p.sub(c).length())); });
    textureStore(distance, id, vec4(d.mul(select(odd.equal(int(1)), float(-1), float(1))).mul(100), normalize(n), min(k, 4000).div(100))).toWriteOnly();
  })().compute(W * H);

  // ---- what lies where: the quads, with a skirt all round so that a point on a skin reads true
  const cols = across + 3, rows = along + COLLAR + 2, verts = cols * rows, pos = new Float32Array(verts * 3), what = new Float32Array(verts * 4), more = new Float32Array(verts * 2), idx = [];
  // (skirts first: where one reaches over another part of the glass, the glass itself is drawn over it)
  const cell = (i, j) => { const a = i * cols + j; idx.push(a, a + cols, a + cols + 1, a, a + cols + 1, a + 1); };
  for (let i = 0; i < rows - 1; i++) { cell(i, 0); cell(i, cols - 2); } for (let j = 1; j < cols - 2; j++) cell(rows - 2, j); for (let i = 0; i < rows - 2; i++) for (let j = 1; j < cols - 2; j++) cell(i, j);
  const geo = new THREE.BufferGeometry(), posA = new THREE.BufferAttribute(pos, 3), whatA = new THREE.BufferAttribute(what, 4), moreA = new THREE.BufferAttribute(more, 2); for (const a of [posA, whatA, moreA]) a.setUsage(THREE.DynamicDrawUsage); geo.setAttribute('position', posA); geo.setAttribute('what', whatA); geo.setAttribute('more', moreA); geo.setIndex(idx);
  const plain = out => { const m = new THREE.NodeMaterial(); m.fragmentNode = out; m.side = THREE.DoubleSide; m.depthTest = m.depthWrite = false; m.toneMapped = false; m.fog = false; m.blending = THREE.NoBlending; return m; };
  const g = attribute('what', 'vec4'), split = (v, f) => { const c = floor(v.mul(f)).div(f).toVar(); return [c, v.sub(c)]; };
  const placeM = plain(Fn(() => { const v = g.toVar(), [a, b] = split(v.x, 512), [c, d] = split(v.y, 32); return vec4(a, b, c, d); })()), bodyM = plain(vec4(g.z, attribute('more', 'vec2').x, g.w, attribute('more', 'vec2').y));
  const mesh = new THREE.Mesh(geo, placeM), scene = new THREE.Scene(), cam = new THREE.OrthographicCamera(0, 1, 0, 1, 0, 2); mesh.frustumCulled = false; scene.add(mesh); cam.position.z = 1;

  let current = null;
  const field = {
    distance, place: placeT.texture, body: bodyT.texture, U, res, along, across,
    get profile() { return current; },
    set(shape, { held = false, joined = null, ...more_ } = {}) {
      refuse('createPieceField: set', more_); if (shape.N !== along || shape.M !== across) throw new Error(`createPieceField: a piece of ${shape.N} by ${shape.M} quads in a field for ${along} by ${across}`);
      const p = pieceProfile(shape, { held, collar, per, joined }), S = p.drawn, J = across + 1, n = p.surface.length / 12, b = p.bounds, reach = margin * 0.75;
      if (n > most) throw new Error(`createPieceField: ${n} pieces of skin; room for ${most}`);
      skinA.array.set(p.surface); skinA.needsUpdate = true; U.skins.value = n; U.thin.value = p.thin; U.bounds.value.set(b.r, b.y0, b.y1, p.depth);
      // (the box is as square in metres as it is in texels, so that a texel is as fine one way as the other)
      const high = b.y1 - b.y0 + 2 * margin, wide = b.r + margin, k = Math.max(high / H, wide / W); U.box.value.set(0, b.y0 - margin, k * W, k * H);
      // node (i, j), j from -1 to M + 1 and i to one past the end; past the end a row that has none repeats the last
      const top = S.N; for (let i = 0; i < rows; i++) {
        const i0 = Math.min(i, top), row = i0 * J, out = i > top; let er = 0, ey_ = 0; if (out) { const a = row, c = Math.max(0, i0 - 1) * J, mid = across >> 1; er = S.r[a + mid] - S.r[c + mid]; ey_ = S.y[a + mid] - S.y[c + mid]; const l = Math.hypot(er, ey_) || 1; er *= reach / l; ey_ *= reach / l; if (i > top + 1) er = ey_ = 0; }
        for (let j = -1; j <= across + 1; j++) {
          const jj = Math.min(Math.max(j, 0), across), a = row + jj, c = row + (jj === 0 ? 1 : jj === across ? across - 1 : jj + 1), c0 = jj === 0 || jj === across ? a : a - 1, v = i * cols + j + 1; let x = S.r[a], z = S.y[a], w = S.w[a], hot = S.celsius[a], along_ = S.s[a], turn = S.turn[a];
          // which way the skin (or the layer) runs there, and how far the mesh's line across the wall goes straight in from it: where the skin was dragged along over softer glass, that line leans, by up to 55 degrees, and is far longer
          const p0 = Math.max(0, i0 - 1) * J + jj, p1 = Math.min(top, i0 + 1) * J + jj, far = Math.hypot(S.r[p1] - S.r[p0], S.y[p1] - S.y[p0]) || 1, axis = i0 === 0, tx = axis ? 1 : (S.r[p1] - S.r[p0]) / far, ty = axis ? 0 : (S.y[p1] - S.y[p0]) / far;
          const ex = S.r[c] - S.r[c0], ey = S.y[c] - S.y[c0], deep = Math.max(Math.abs(ex * ty - ey * tx), 0.2 * Math.hypot(ex, ey), 1e-7), per_ = deep / Math.max(Math.abs(S.w[c] - S.w[c0]), 1e-6);
          if (j !== jj) { // straight out from the skin; and what changes with the depth goes on there as it was going, or a point near the skin, read between texels on either side of it, would be off by turns
            const side = j < 0 ? 1 : -1, aside = axis ? 0 : (ex * tx + ey * ty) / far, on = f => (S[f][c] - S[f][a] - aside * (S[f][p1] - S[f][p0])) * reach / deep; x += side * ty * reach; z -= side * tx * reach; w -= on('w'); hot -= on('celsius'); turn -= on('turn'); along_ = along_ < 0 ? Math.min(along_ - on('s'), -1e-9) : Math.max(along_ - on('s'), 0);
          }
          pos[3 * v] = x + er; pos[3 * v + 1] = z + ey_; pos[3 * v + 2] = 0; what[4 * v] = along_; what[4 * v + 1] = turn; what[4 * v + 2] = w; what[4 * v + 3] = hot; more[2 * v] = per_; more[2 * v + 1] = Math.min(Math.max((S.turn[p1] - S.turn[p0]) / far, -2e4), 2e4);
        }
      }
      posA.needsUpdate = whatA.needsUpdate = moreA.needsUpdate = true;
      const [x0, z0, w_, h_] = U.box.value.toArray(); cam.left = x0; cam.right = x0 + w_; cam.top = z0; cam.bottom = z0 + h_; cam.updateProjectionMatrix();
      current = p; return field;
    },
    bake() {
      if (sort) renderer.compute(sort); renderer.compute(draw); const was = renderer.getRenderTarget(), auto = renderer.autoClear, tone = renderer.toneMapping, mrt = renderer.getMRT?.() ?? null; renderer.autoClear = true; renderer.toneMapping = THREE.NoToneMapping; renderer.setMRT?.(null);
      for (const [t, m] of [[placeT, placeM], [bodyT, bodyM]]) { mesh.material = m; renderer.setRenderTarget(t); renderer.render(scene, cam); }
      renderer.setRenderTarget(was); renderer.autoClear = auto; renderer.toneMapping = tone; renderer.setMRT?.(mrt); return field;
    },
    dispose() { distance.dispose(); placeT.dispose(); bodyT.dispose(); geo.dispose(); placeM.dispose(); bodyM.dispose(); },
  };
  return field;
}
