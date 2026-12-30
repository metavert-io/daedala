// The coloured light a glass throws on the surface it stands on: light from the room's sources followed through both walls
// of a piece drawn by daedala/nodes/glass and drawn where it lands, brighter where the glass gathers it, dimmed and coloured by
// what it crossed, with the canes' shadows in it. For a page (three.js TSL, WebGPU) or headless.
//
// How: each source is a set of points spread over it. From each point a net of rays covers the glass; each ray is bent at every
// skin and lands somewhere, and each cell of the net is drawn as two triangles where its corners land, as bright as the light
// in the cell's cone is there over that patch; where the cell would have landed with no glass, the light is taken away. No
// noise, and nothing blinks: the net stays still. A turning piece is round but for its colours, so the net is traced once
// (trace()) and only what the light crossed (the turn, the place along the wall) is looked up again as it turns
// (update(turn)), which costs one draw. What the skins reflect is left out: about 8% of the light a wall meets head on, more at a
// slant, spread over the room.
//
// createGlassCaustics(renderer, { glass (from createGlass), pose: Matrix4 (where it stands, before it turns), y (the surface's
//   height, m), centre: [x, z], size (m, of the square covered), res, net (cells a side), sources: [{ name, points: [[x, y, z],
//   ...], lines, inside, net, size, centre }], blur (m) })
//   lines: this source is small enough to draw the relief of the glass, its ribs and cords, as fine lines: its net is traced again at
//   every update, since they turn with the glass (the others see the glass smooth); a net of its own may be finer
//   size, centre: a source may cover a square of its own: light from low down throws the pattern far, light from above keeps it near and fine
//   inside: and what of its light falls on the inside of a hollow glass, once it has come through the wall that stands before that: on a tile of its own (tiles.of[name + ' inside']), the glass as one sees it down that light: across it, level, from
//   left to right, and up it from its foot to its rim (v), one way and the other from the middle of its bounds as far as the ball round it reaches. What lights a cane there from behind. (Only what came through a wall: whatever
//   comes in at the mouth has met no glass, and where the rim shades it is told better from its outline; and none that ran to and fro in the wall first. From the first of the source's points alone, and so as sharp as the net tells it: near the glass they are as good as one)
//   -> { texture (one sheet, a tile for each source), node(name, p) -> vec3: the light from that source landing at a point of
//        the surface, as a share of what would land with no glass there (1 far from it), inner(name, p) -> vec3: what comes through a wall to a point inside, p in the glass's own place before it turns, as a share of what a thing there that faces the source would get, trace(), update(turn, which), U, stats() }
// share: another of these with the same sources, res and square: both draw on its sheet, whichever updates last (one bowl in
// two glasses, one texture in the shaders that read it).
// fit(pose): the glass has another shape now, or stands elsewhere: the nets are laid round it again, as wide as it is, and it has to be
// traced again. (The squares stay as they were: what a much larger piece throws may not fit on them.)
// Multiply a surface's straight light from each source by its node; light that has bounced round the room needs only a soft
// shadow.
import * as THREE from 'three/webgpu';
import { Fn, If, Loop, Break, float, int, bool, vec2, vec3, vec4, uniform, texture, storage, instancedArray, instanceIndex, vertexIndex, varying, abs, atan, clamp, dot, exp, floor, length, max, min, mix, normalize, reflect, refract, select, smoothstep, hash, uv, positionGeometry } from 'three/tsl';
import { deeperAt, fresnel, gatheredAt, glassShape, pressed, reachOf, rodOf, rodStops, thinned, toSkin } from '../nodes/glass.js';
import { refuse } from './options.js';

const TAU = Math.PI * 2;

export function createGlassCaustics(renderer, { glass, pose = new THREE.Matrix4(), y = 0, centre = [0, 0], size = 0.8, res = 512, net: cells_ = 112, sources, blur = 0.0015, crossings = 10, share = null, ...rest }) {
  refuse('createGlassCaustics', rest); sources.forEach(s => refuse('createGlassCaustics: a source', s, ['name', 'points', 'lines', 'inside', 'net', 'size', 'centre']));
  const { field, optics, parts: { coats, canes, veil, flecks = [], relief, raised, cased, draws, U: G } } = glass, turning = uniform(0), casing = cased ? G.cased : null, plain = glassShape(field, [], [], null, null, null, casing), rippled = relief && glassShape(field, [], [], null, null, g => relief({ ...g, turn: g.turn.add(turning) }), casing);
  if (flecks.some(f => !f.within)) throw new Error('createGlassCaustics: of metal it knows only a crowd of plates or leaf (flecks `within` some places): what single flecks cast is not worked out');
  if (raised && G.raised.value > 0) throw new Error('createGlassCaustics: it does not bend light through what is raised on the glass: set its U.raised to 0 first');
  const U = { turn: turning, toLocal: uniform(pose.clone().invert()), toWorld: uniform(pose.clone()) };
  // the ball that holds the glass where it stands: its middle, and how wide it is
  const hub = uniform(new THREE.Vector3()), ballR = uniform(0), round = at => { const b = field.profile.bounds; hub.value.set(0, (b.y0 + b.y1) / 2, 0).applyMatrix4(at); ballR.value = Math.hypot(b.r, (b.y1 - b.y0) / 2) * 1.01; }; round(pose);
  const seen = (view, p) => { const q = view.mul(vec4(p, 1)).toVar(); return q.xy.div(q.w); };
  const orth = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);   // (the drawing places its own points)
  const layers = {}, many_ = sources.length + sources.filter(q => q.inside).length, cols = Math.ceil(Math.sqrt(many_)), rows = Math.ceil(many_ / cols), grid = vec2(cols, rows); let tiled = 0; const place = () => { const k = tiled++; return [k % cols, Math.floor(k / cols)]; };
  const sheet = () => { const t = new THREE.RenderTarget(res * cols, res * rows, { type: THREE.HalfFloatType, depthBuffer: false, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter }); t.texture.colorSpace = THREE.NoColorSpace; t.texture.generateMipmaps = false; return t; };
  if (share && (share.sheets.raw.width !== res * cols || share.sheets.raw.height !== res * rows)) throw new Error('createGlassCaustics: share needs the same number of sources and the same res');
  const raw = share ? share.sheets.raw : sheet(), smooth = share ? share.sheets.smooth : sheet();

  for (const src of sources) {
    const K = src.points.length, shape = src.lines && rippled ? rippled : plain, net = src.net ?? cells_, wide = src.size ?? size, mid = src.centre ?? centre, V = (net + 1) * (net + 1), C = net * net * 2;
    // the net from each point: a square facing it, round the ball that holds the glass
    const sides = () => { const across = [], up = []; for (const p of src.points) { const w = hub.value.clone().sub(new THREE.Vector3(...p)).normalize(), u = new THREE.Vector3(0, 1, 0).cross(w); if (u.lengthSq() < 1e-6) u.set(1, 0, 0); u.normalize(); const v = w.clone().cross(u); across.push(u.x, u.y, u.z, 0); up.push(v.x, v.y, v.z, 0); } return [across, up]; };
    const kept = a => new THREE.StorageBufferAttribute(new Float32Array(a), 4), hold = a => storage(a, 'vec4', K).toReadOnly(), faces = sides().map(kept), aim = () => sides().forEach((v, i) => { faces[i].array.set(v); faces[i].needsUpdate = true; });
    const from = hold(kept(src.points.flatMap(p => [...p, 0]))), [right, over] = faces.map(hold);
    // corner c of point k's net, in space
    const knot = (k, c) => { const at = vec2(float(c.mod(net + 1)), float(c.div(net + 1))).div(net).sub(0.5).mul(ballR).mul(2); return hub.add(right.element(k).xyz.mul(at.x)).add(over.element(k).xyz.mul(at.y)); };
    // per corner of the net: where it lands and what share got through; the two walls it crossed (turn as cosine and sine, s,
    // metres of glass); which way it went (so a cell is only drawn when its corners went the same way)
    // (met: where it lands on the inside, in the glass's own place, and what share of it the skins before that let by; or -1. For the first point's net)
    const land = instancedArray(V * K, 'vec4'), one = instancedArray(V * K, 'vec4'), two = instancedArray(V * K, 'vec4'), shine = instancedArray(C * K, 'float'), met = src.inside ? instancedArray(V, 'vec4') : null;
    const trace = Fn(() => {
      const id = int(instanceIndex), k = id.div(V), c = id.mod(V), L = from.element(k).xyz, aimed = knot(k, c).toVar();
      const o = U.toLocal.mul(vec4(L, 1)).xyz.toVar(), d = normalize(U.toLocal.mul(vec4(aimed.sub(L), 0)).xyz).toVar();
      const inside = bool(false).toVar(), through = float(1).toVar(), way = float(1).toVar(), n = int(0).toVar(), a = vec4(0).toVar(), e = vec4(0).toVar(), lost = bool(false).toVar(), out = bool(false).toVar(), within = met ? vec4(0, 0, 0, -1).toVar() : null;
      Loop({ start: int(0), end: int(crossings), type: 'int', condition: '<' }, () => {
        const side = select(inside, float(-1), float(1)).toVar(), range = shape.span(o, d).toVar();
        const { t, found } = toSkin(shape, o, d, side, select(inside, float(1e-4), max(range.x, 5e-5)), select(inside, float(2), range.y).toVar());
        If(found.not(), () => { out.assign(true); Break(); });
        const p = o.add(d.mul(t)).toVar(), nrm = shape.face(p).n.toVar();
        If(inside, () => {
          const between = mix(o, p, 0.5).toVar(), m = shape.inGlass(between), r = max(length(between.xz), 1e-4), w = vec4(m.x.cos().mul(r), m.x.sin().mul(r), m.y, t.mul(shape.casing(o, p)));   // (r: how far from the axis; t: the metres of it that hold the colour)
          If(n.equal(int(0)), () => { a.assign(w); }).ElseIf(n.equal(int(1)), () => { e.assign(w); }); n.addAssign(1);
        });
        if (met) If(inside.not().and(way.equal(17)).and(k.equal(int(0))), () => { If(shape.inGlass(p.sub(nrm.mul(2e-4))).z.greaterThan(0.5), () => { within.assign(vec4(p, through)); }); });   // (17: it went into glass once, and out of it again)
        const cs = clamp(abs(dot(nrm, d)), 0.002, 1), eta = select(inside, G.ior, float(1).div(G.ior)), F = fresnel(cs, eta).toVar();
        If(F.greaterThanEqual(0.9999), () => { d.assign(normalize(reflect(d, nrm))); o.assign(p.sub(nrm.mul(1e-5))); way.assign(way.mul(3).add(1)); })
          .Else(() => { through.mulAssign(float(1).sub(F)); d.assign(normalize(refract(d, nrm.mul(side), eta))); o.assign(p.sub(nrm.mul(side).mul(1e-5))); inside.assign(inside.not()); way.assign(way.mul(3).add(2)); });
      });
      const wo = U.toWorld.mul(vec4(o, 1)).xyz.toVar(), wd = U.toWorld.mul(vec4(d, 0)).xyz.toVar();
      lost.assign(out.not().or(wd.y.greaterThan(-0.02)));
      const hit = wo.add(wd.mul(float(y).sub(wo.y).div(min(wd.y, -1e-3))));
      land.element(id).assign(vec4(hit.x, hit.z, through, select(lost, float(-1), way)));
      one.element(id).assign(a); two.element(id).assign(e); if (met) If(k.equal(int(0)), () => { met.element(c).assign(within); });
    })().compute(V * K);
    // the corners of triangle `tri`
    const corners = tri => { const k = tri.div(C), t = tri.mod(C), cell = t.div(2), ix = cell.mod(net), iy = cell.div(net), base = k.mul(V).add(iy.mul(net + 1)).add(ix), up = t.mod(2).equal(int(0));
      return [base, base.add(select(up, int(1), int(net + 2))), base.add(select(up, int(net + 2), int(net + 1)))]; };
    // how bright each triangle is where it lands, against the bare light there; and whether any of it met the glass
    const weigh = Fn(() => {
      const tri = int(instanceIndex), k = tri.div(C).toVar(), [i, j, l] = corners(tri).map(v => v.toVar()), p = land.element(i).toVar(), q = land.element(j).toVar(), r = land.element(l).toVar(), L = from.element(k).xyz.toVar();
      const e = q.xy.sub(p.xy), f = r.xy.sub(p.xy), area = abs(e.x.mul(f.y).sub(e.y.mul(f.x))).mul(0.5), met = p.w.notEqual(1).or(q.w.notEqual(1)).or(r.w.notEqual(1));
      const same = p.w.equal(q.w).and(q.w.equal(r.w)).and(p.w.greaterThan(1));
      // the cone of light: the cell seen from the source; on the surface light falls as h / d^3
      const m = knot(k, i.mod(V)).add(knot(k, j.mod(V))).add(knot(k, l.mod(V))).div(3).sub(L).toVar(), d = length(m), side = ballR.mul(2 / net), cone = side.mul(side).div(2).mul(length(hub.sub(L))).div(d.mul(d).mul(d));
      const x = p.xy.add(q.xy).add(r.xy).div(3), h = L.y.sub(y), D = length(vec3(x.x.sub(L.x), h, x.y.sub(L.z)));
      shine.element(tri).assign(select(same, min(cone.mul(D.mul(D).mul(D)).div(h.mul(max(area, 1e-12))), 60).div(K), select(met, float(-1), float(-2))));   // (-1: glass, but torn; -2: none)
    })().compute(C * K);

    // ---- drawing: the glass's shadow taken away, then each cell where it lands
    const scene = new THREE.Scene();
    const add = m => { m.blending = THREE.CustomBlending; m.blendEquation = THREE.AddEquation; m.blendSrc = THREE.OneFactor; m.blendDst = THREE.OneFactor; m.blendSrcAlpha = THREE.ZeroFactor; m.blendDstAlpha = THREE.OneFactor; m.depthTest = m.depthWrite = false; m.transparent = m.forceSinglePass = true; m.side = THREE.DoubleSide; m.toneMapped = false; m.fog = false; return m; };   // (in one pass: it only adds up, so three needn't draw the cells that landed face down first, and the rest after them)
    const clip = p => vec4(p.x.sub(mid[0]).div(wide / 2), p.y.sub(mid[1]).div(-wide / 2), 0.5, 1);
    // (no position attribute: three would draw no more vertices than it holds)
    const many = n => { const g = new THREE.BufferGeometry(); g.setDrawRange(0, n); g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9); return g; };
    const mesh = (n, m, order) => { const x = new THREE.Mesh(many(n), m); x.frustumCulled = false; x.renderOrder = order; scene.add(x); return x; };

    // each tile starts as light that met no glass: 1 everywhere
    const starts = (scene, v) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicNodeMaterial({ depthTest: false, depthWrite: false, toneMapped: false, fog: false })); m.material.vertexNode = vec4(positionGeometry.xy, 0.5, 1); m.material.fragmentNode = vec4(vec3(v), 1); m.frustumCulled = false; m.renderOrder = -1; scene.add(m); }; starts(scene, 1);

    const vi = int(vertexIndex), tri = vi.div(3), [i0, i1, i2] = corners(tri), corner = vi.mod(3), id = select(corner.equal(int(0)), i0, select(corner.equal(int(1)), i1, i2)), bright = shine.element(tri), L4 = land.element(id);
    // where a cell that met the glass would have landed without it (none if it was heading up, or nearly level)
    const hole = add(new THREE.MeshBasicNodeMaterial()), S0 = from.element(tri.div(C)).xyz, level = w => { const g = knot(tri.div(C), w.mod(V)).sub(S0); return g.y.div(length(g)).greaterThan(-0.03); };
    const g0 = knot(tri.div(C), id.mod(V)).sub(S0), t0 = float(y).sub(S0.y).div(min(g0.y, -1e-4)), bare = S0.add(g0.mul(t0));
    hole.vertexNode = select(bright.greaterThan(-1.5).and(level(i0).or(level(i1)).or(level(i2)).not()), clip(bare.xz), vec4(2, 2, 2, 1)); hole.fragmentNode = vec4(vec3(-1 / K), 0); mesh(3 * C * K, hole, 0);

    const cells = add(new THREE.MeshBasicNodeMaterial());
    cells.vertexNode = select(bright.greaterThan(0), clip(L4.xy), vec4(2, 2, 2, 1));
    const vb = varying(bright.mul(L4.z)), va = varying(one.element(id)), ve = varying(two.element(id));
    // what a wall crossed at this turn lets through: the clear glass, the coats, and the canes over their share
    const wall = w => Fn(() => {
      const T = float(20), keep = vec3(1).toVar(), s = w.z, m = w.w;
      keep.mulAssign(optics.pass('clear', m, T));
      coats.forEach((c, j) => { const all = m.mul(G.coats[j].to.sub(G.coats[j].from)).mul(G.coats[j].strength), at = { turn: atan(w.y, w.x).add(U.turn), s }; if (!c.other) { keep.mulAssign(optics.pass(c.glass, all.mul(c.vary ? c.vary(at) : 1), T)); return; } const v = vec2(c.vary(at)).toVar(); keep.mulAssign(optics.pass(c.glass, all.mul(v.x), T, v.y)); });   // (a coat of two glasses says how much of it is the second)
      // (metal stops what meets it: over an area, as much as it covers of that)
      flecks.forEach(f => { const at = { turn: atan(w.y, w.x).add(U.turn), s }, covers = f.torn ? vec3(f.torn(at)).toVar() : null; keep.mulAssign(float(1).sub(clamp(f.within(at), 0, 1).mul(covers ? max(covers.x, 1).mul(max(covers.y, 1)).reciprocal().mul(1 - (f.lost ?? 0)) : min(length(w.xy).mul(TAU / f.around * f.along).reciprocal().mul((f.size[0] ** 2 + f.size[0] * f.size[1] + f.size[1] ** 2) / 3), 1).mul(f.share ?? 1)))); });
      if (veil) keep.mulAssign(exp(m.mul(veil.to - veil.from).mul(G.veil).mul(-2)));   // (what a white layer lets straight through; what it scatters on goes everywhere, and is the page's to add)
      if (canes) {
        const grown = canes.gathered ? gatheredAt(G.gathered, canes.rods, s) : null, kept = canes.keeps ? G.whiteness.mul(clamp(canes.keeps(T), 0, 1)).toVar() : G.whiteness, milk = grown ? kept.mul(deeperAt(G.gathered, grown)).toVar() : kept, flat_ = canes.shallower ? float(canes.shallower(s)).toVar() : float(1), u = atan(w.y, w.x).add(U.turn).sub(canes.twist(s).mul(G.twist)).mul(canes.count / TAU).toVar(), cell = floor(u).toVar(), shade = float(1).toVar(), ragged = canes.ends ? canes.ragged ?? 0 : 0, there = canes.ends ? smoothstep(G.ends.x, G.ends.x.add(0.004), s).mul(ragged ? 1 : smoothstep(G.ends.y, G.ends.y.sub(0.004), s)) : float(1);   // (they begin and stop where they do in the glass)
        // (a rod that is out of reach is passed over: this was the half of what a picture of such light costs)
        for (const dc of [-1, 0, 1]) canes.rods.forEach((rod, ri) => { const c = cell.add(dc), k = c.sub(floor(c.div(canes.count)).mul(canes.count)), by = draws.near ? draws.near(rod, ri, k, grown) : { at: rod.at, wing: reachOf(rod, grown) }; If(abs(u.sub(c).sub(by.at)).lessThan(by.wing), () => {
          const rod_ = rodOf(rod, ri, k, s, draws), x = u.sub(c).sub(rod_.at).div(grown ? rod_.half.mul(grown.times).add(pressed(rod, grown)) : rod_.half), flat = max(float(1).sub(x.mul(x)), 0).sqrt().toVar(), half = flat.mul(rod.thick / 2), chord = max(min(half.add(rod.depth), canes.shallower ? flat_.reciprocal() : 1).sub(max(float(rod.depth).sub(half), 0)), 0).mul(flat_).mul(rod.lens ? thinned(max(flat, 1e-3), rod.lens) : 1).mul(rod_.much ?? 1).mul(m).mul(ragged ? there.mul(rodStops(ragged, ri, k, s, G.ends.y, draws)) : there);
          // (chord: of a rod that reaches out of the glass, only what lies in it, and as much less as it is thinner toward its sides, or pressed wider there.) What gets through a white rod is spread wide: about a third of it lands here
          shade.mulAssign(mix(float(1), float(0.35).div(chord.mul(milk).add(1)), min(chord.mul(milk).mul(2), 1)));
        }); });
        keep.mulAssign(shade);
      }
      return keep;
    })();
    cells.fragmentNode = Fn(() => { const c = vec3(vb).toVar(); If(va.w.greaterThan(0), () => { c.mulAssign(wall(va)); }); If(ve.w.greaterThan(0), () => { c.mulAssign(wall(ve)); }); return vec4(c, 0); })();
    mesh(3 * C * K, cells, 1);

    layers[src.name] = { trace, weigh, scene, aim, K, V, C, again: shape === rippled, wide, mid, tile: place() };
    // ---- the same cells once more, on the inside of the glass, as one sees that from the source: each as bright as it was wide before it met any, against how wide it is there. (view: from the glass's own place to the tile, -1 to 1 each way, seen
    // from the point it comes from)
    if (met) {
      const view = uniform(new THREE.Matrix4()), own = new THREE.Scene(), all = add(new THREE.MeshBasicNodeMaterial()), P = [i0, i1, i2].map(i => met.element(i).toVar()), at = P.map(q => seen(view, q.xyz).toVar()), u = at[1].sub(at[0]), v = at[2].sub(at[0]), area = abs(u.x.mul(v.y).sub(u.y.mul(v.x))).mul(0.5);
      const where = select(corner.equal(int(0)), at[0], select(corner.equal(int(1)), at[1], at[2])), through = select(corner.equal(int(0)), P[0].w, select(corner.equal(int(1)), P[1].w, P[2].w)), light = varying(min(float(2 / net / net).div(max(area, 1e-9)), 60).mul(through)), w = varying(one.element(id));
      all.vertexNode = select(min(min(P[0].w, P[1].w), P[2].w).greaterThan(0), vec4(where.x, where.y.negate(), 0.5, 1), vec4(2, 2, 2, 1)); all.fragmentNode = vec4(vec3(light).mul(wall(w)), 0); starts(own, 0); const m = new THREE.Mesh(many(3 * C), all); m.frustumCulled = false; m.renderOrder = 1; own.add(m);
      const looks = () => { const b = field.profile.bounds, c = new THREE.Vector3(0, (b.y0 + b.y1) / 2, 0), L = new THREE.Vector3(...src.points[0]).applyMatrix4(U.toLocal.value), w = c.clone().sub(L), d = w.length(), k = d / ballR.value; w.divideScalar(d); const a = new THREE.Vector3(0, 1, 0).cross(w); if (a.lengthSq() < 1e-6) a.set(1, 0, 0); a.normalize(); const o = w.clone().cross(a); view.value.set(a.x * k, a.y * k, a.z * k, -a.dot(c) * k, o.x * k, o.y * k, o.z * k, -o.dot(c) * k, 0, 0, 0, 0, w.x, w.y, w.z, -w.dot(L)); };
      layers[src.name].inner = { scene: own, tile: place(), view, looks };
    }
  }
  // a small blur joins the points' separate pictures into one soft one, tile by tile
  const quad = new THREE.QuadMesh(new THREE.MeshBasicNodeMaterial({ depthTest: false, depthWrite: false, toneMapped: false, fog: false })), step = uniform(blur / size);
  const here = uniform(new THREE.Vector2());
  quad.material.fragmentNode = Fn(() => { const q = uv().toVar(), c = vec3(0).toVar(), edge = 0.5 / res; let W = 0;
    for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) { const w = Math.exp(-(i * i + j * j) / 3); W += w; c.addAssign(texture(raw.texture, clamp(q.add(vec2(step.mul(i), step.mul(j))), edge, 1 - edge).add(here).div(grid)).level(0).rgb.mul(w)); } return vec4(c.div(W), 1); })();

  const api = {
    U, texture: smooth.texture, sheets: { raw, smooth }, tiles: { cols, rows, of: Object.fromEntries(Object.entries(layers).flatMap(([k, l]) => [[k, l.tile], ...(l.inner ? [[`${k} inside`, l.inner.tile]] : [])])) },
    node(name, p) {
      const l = layers[name]; if (!l) throw new Error(`createGlassCaustics: no source called '${name}' (${Object.keys(layers).join(', ')})`);
      const q = vec2(p.x.sub(l.mid[0]).div(l.wide).add(0.5), p.z.sub(l.mid[1]).div(l.wide).add(0.5)).toVar(), edge = min(min(q.x, float(1).sub(q.x)), min(q.y, float(1).sub(q.y))), in_ = clamp(q, 0.5 / res, 1 - 0.5 / res);
      return mix(vec3(1), texture(smooth.texture, in_.add(vec2(l.tile[0], l.tile[1])).div(grid)).level(0).rgb, smoothstep(0, 0.03, edge));
    },
    inner(name, p) {
      const l = layers[name]?.inner; if (!l) throw new Error(`createGlassCaustics: no source called '${name}' that shines on the \`inside\``);
      return texture(smooth.texture, clamp(seen(l.view, p).mul(0.5).add(0.5), 0.5 / res, 1 - 0.5 / res).add(vec2(...l.tile)).div(grid)).level(0).rgb;
    },
    fit(at = pose) { U.toLocal.value.copy(at).invert(); U.toWorld.value.copy(at); round(at); for (const l of Object.values(layers)) l.aim(); return api; },
    trace() { if (glass.parts.askew && field.profile.bounds.y1 > G.askew.from.value) throw new Error('createGlassCaustics: it follows light through glass that is true to its axis: part of this one is askew'); for (const l of Object.values(layers)) if (!l.again) { renderer.compute(l.trace); renderer.compute(l.weigh); } return api; },
    // which: the names of the sources to draw again (all of them). What a wide source throws is soft, so on a slow turn those can take turns,
    // one a frame; each has its own tile, and the others stay as they were
    update(turn = 0, which = Object.keys(layers)) {
      U.turn.value = turn; const list = which.map(n => { if (!layers[n]) throw new Error(`createGlassCaustics: no source called '${n}' (${Object.keys(layers).join(', ')})`); return layers[n]; }); for (const l of list) if (l.again) { renderer.compute(l.trace); renderer.compute(l.weigh); }
      const was = renderer.getRenderTarget(), auto = renderer.autoClear, into = (t, l, draw) => { t.viewport.set(l.tile[0] * res, l.tile[1] * res, res, res); t.scissor.copy(t.viewport); t.scissorTest = true; renderer.setRenderTarget(t); draw(); t.scissorTest = false; t.viewport.set(0, 0, t.width, t.height); };
      renderer.autoClear = false; for (const l of list) into(raw, l, () => renderer.render(l.scene, orth)); for (const l of list) { here.value.set(...l.tile); step.value = blur / l.wide; into(smooth, l, () => quad.render(renderer)); }
      for (const { inner: l } of list) if (l) { l.looks(); into(smooth, l, () => renderer.render(l.scene, orth)); }   // (one point's picture: there is nothing to join)
      renderer.setRenderTarget(was); renderer.autoClear = auto; return api;
    },
    stats: () => ({ rays: Object.values(layers).reduce((a, l) => a + l.K * l.V, 0), triangles: Object.values(layers).reduce((a, l) => a + l.K * l.C, 0) }),
    dispose() { if (!share) { raw.dispose(); smooth.dispose(); } },
  };
  return api;
}
