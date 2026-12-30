// Drawing the liquid: a smooth surface made in screen space from its particles (van der Laan, Green and Sainz 2009; Müller,
// Schirm and Duthaler 2007 for the mesh), lit by the scene like any other surface, so reflections in screen space (SSR),
// temporal anti-aliasing and bloom treat it as they do the rest.
//
// Each frame, before the scene is drawn (update(camera)):
//   1. depth: every particle a sphere facing the camera, the nearest front kept (linear depth);
//   2. thickness and foam: every particle's chord through it added up (how much water the light crosses), and the
//      whitewater's foam (if given) in a second channel;
//   3. the depth smoothed (a bilateral filter, across then down, its width a fixed size in the world), so the particles read
//      as one surface.
// The surface itself (mesh) is a grid fixed to the screen whose vertices are lifted to the smoothed depth: a real surface
// in the world, so it has positions, normals (from the smoothed depth, per pixel), depth and motion for the scene's passes.
// It shows what is behind it bent by its normal (refraction), dimmed and tinted by the thickness (absorption: Beer-Lambert),
// reflects the scene's lights and environment at water's Fresnel, and turns white with foam.
//
// createLiquidSurface(renderer, liquid (or a list of them: one surface for several regions), { radius (m, a particle's sphere; 1.0 dx), smooth (m, the filter's width; 3 dx),
//   scale (resolution of the passes, 0.75), grid (pixels per vertex of the mesh, 4), absorption: [r, g, b] (per metre),
//   color: [r, g, b] (scattered tint), refraction (strength), refractionDepth (m, the most water it counts, 1.5), foam: whitewater pool (optional), roughness, fadeThin: [from, to]
//   (m: thinner water left to the page's own), fadeBoxes: [{ min, max, width, sides } or { liquid, width, sides }] (regions'
//   sides faded: a box, or a region's own box wherever relocate has put it; sides, of x0, x1, z0, z1, those that meet the
//   host's water; dither: false, brought to the host's height and tint there but never faded out), host: { height(xz) -> TSL world height of the water round the regions, color(W) -> its tint } (toward the
//   sides the surface takes both, so it meets that water with no step or seam; its own faces under the host's surface there
//   are dropped), over: { margin (m), under (m), own: [{ min, max }] } (the host's water stays drawn over the region; where
//   the region's water lies within margin of it, this surface is drawn `under` metres beneath it (the host's covers it), and
//   where it stands higher it rises out of the host's to its own height over another margin; in full inside `own` boxes (a
//   notch's slot, where the page cuts its water away): for regions at sea, where no seam may show. The host's height must be
//   the height of the water as drawn),
//   mask (W => TSL 0 to 1: where the region shows at all, dithered out elsewhere),
//   sink ('auto' or m: the surface drawn lower by how far the particles' spheres stand proud of their water, from the
//   camera's angle), dropScale, dropDensity, iterations, foamColor,
//   stretch (s: each particle on its way down or across drawn out behind it along its velocity as seen from the camera,
//   |v| times this long, over the way it came, as a stream's particles stand for the water between them: a pour reads as
//   one glassy rope, not a string of beads, and never reaches past where its water is (into a vessel's floor, say); water
//   going up, which has just bounced, stays round; needs the source's buffers.vel; 0, the default: round), stretchMax (m, the longest a particle is drawn out, 4 radii), thin: [from, to, scale]
//   (m/s: particles moving faster than `from` drawn narrower, down to `scale` of the radius at `to`, as a falling stream is
//   narrower than the body of water it left; none by default), normal: ({ W, N }) -> N (detail on the normal, view space),
//   colorAt: ({ W, thick, tint }) -> vec3 (the colour at a world point, from its thickness: both for sand and the like),
//   edge: { width (m), lip (0 to 1, 0.7) } (the water's outline drawn where it covers half of a disc `width` across round
//   each point, so it comes out a smooth curve, not the particles' lattice nor the mesh's cells in steps; and over that
//   width in from it the normal turns out toward the outline, by `lip` at the outline itself, as a puddle's edge rounds
//   down to what it lies on and catches the light (with floor, only where the water lies on the floor); none by default),
//   floor: { y (m), depth (m, 2 radii) } (water lying within `depth` of a floor at height y is a film on it, its normal the
//   floor's: a puddle as flat as it is) })
// -> { mesh (add it to the scene), update(camera) (before rendering), targets, U, setSize(w, h) }
import * as THREE from 'three/webgpu';
import {
  Fn, If, float, vec2, vec3, vec4, uv, uniform, texture, screenUV, screenSize, cameraNear, cameraFar, cameraProjectionMatrix,
  cameraViewMatrix, cameraProjectionMatrixInverse, cameraWorldMatrix, positionGeometry, viewZToPerspectiveDepth, Discard,
  clamp, max, min, exp, dot, normalize, length, mix, smoothstep, select, abs, viewportSharedTexture, pow, sqrt, storage, int,
  cross, cameraPosition, floor, varying,
} from 'three/tsl';

export function createLiquidSurface(renderer, liquid, o = {}) {
  const dx = Array.isArray(liquid) ? Math.max(...liquid.map(l => l.dx)) : liquid.dx, R = o.radius ?? 1.0 * dx;
  const U = {
    radius: uniform(R), smooth: uniform(o.smooth ?? 3 * dx), absorption: uniform(new THREE.Vector3(...(o.absorption ?? [0.45, 0.09, 0.06]))),
    tint: uniform(new THREE.Color(...(o.color ?? [0.02, 0.06, 0.07]))), refraction: uniform(o.refraction ?? 0.06), foamBright: uniform(o.foamBright ?? 0.12),
    texel: uniform(new THREE.Vector2(1, 1)), dir: uniform(new THREE.Vector2(1, 0)), projScale: uniform(1), frame: uniform(0),
  };
  const scale = o.scale ?? 0.75;
  // (each pass as many channels as it holds: the depth one (32-bit), the thickness and foam two (16-bit), the smoothed depth
  // and thickness two (32-bit): at 1080p 31 MB, where four channels each took 67)
  const rtOpts = { type: THREE.HalfFloatType, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter, depthBuffer: true };
  const nearest = { type: THREE.FloatType, magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter };
  const depthRT = new THREE.RenderTarget(1, 1, { ...rtOpts, ...nearest, format: THREE.RedFormat });
  const thickRT = new THREE.RenderTarget(1, 1, { ...rtOpts, format: THREE.RGFormat, depthBuffer: false });
  const blurA = new THREE.RenderTarget(1, 1, { ...rtOpts, ...nearest, format: THREE.RGFormat, depthBuffer: false });
  const blurB = new THREE.RenderTarget(1, 1, { ...rtOpts, ...nearest, format: THREE.RGFormat, depthBuffer: false });
  for (const rt of [depthRT, thickRT, blurA, blurB]) rt.texture.colorSpace = THREE.NoColorSpace;

  // ---- particles as camera-facing spheres (every region given: one surface for them all)
  const sources = Array.isArray(liquid) ? liquid : [liquid];
  // (o.stretch: drawn out along the velocity seen from the camera: an ellipse whose short half-axis is the radius and whose
  // long one is the radius plus half of |v| stretch, at most stretchMax, set back along the velocity so that its front is
  // the particle's own (a trail over where it has just been, never ahead of it); its depth and chord are a cylinder's of
  // that radius. Only water on its way down or across is drawn out: water going up has just bounced off something (a
  // splash off a cup's floor), and a straight trail back along its way up would reach through what it bounced off)
  const shape = (velAttr, radius) => {
    if (!velAttr || !o.stretch) return null;
    const vv = cameraViewMatrix.mul(vec4(velAttr.xyz, 0)).xy, sp = length(vv);
    // (normalized with a hair added along y: a particle at rest, or moving straight at the camera, is drawn round)
    const dir = normalize(vv.add(vec2(0, 1e-7)));
    const up = smoothstep(-0.2, 0.2, velAttr.y.div(length(velAttr.xyz).add(1e-6)));
    const along = min(sp.mul(o.stretch * 0.5).mul(float(1).sub(up)), float(o.stretchMax ?? 4 * R)).add(radius);
    // (side: dir turned a quarter clockwise, so (side, dir) keeps the quad's winding and it faces the camera)
    return { dir, side: vec2(dir.y, dir.x.negate()), along, back: along.sub(radius) };
  };
  const sprite = (posAttr, radius, velAttr = null) => Fn(() => {
    const c = posAttr.xyz, alive = posAttr.w.greaterThan(0.5);
    const vc = cameraViewMatrix.mul(vec4(c, 1)).xyz, q = uv().mul(2).sub(1), sh = shape(velAttr, radius);
    const vp = sh ? vc.add(vec3(sh.side.mul(q.x.mul(radius)).add(sh.dir.mul(q.y.mul(sh.along).sub(sh.back))), 0)) : vc.add(vec3(q.mul(radius), 0));
    return select(alive, cameraProjectionMatrix.mul(vec4(vp, 1)), vec4(0, 0, -2, 1));
  })();
  // the sphere's front at this pixel: view z, and the chord through it
  const sphereAt = (posAttr, radius) => {
    const q = uv().mul(2).sub(1), r2 = dot(q, q);
    const vc = cameraViewMatrix.mul(vec4(posAttr.xyz, 1)).xyz;
    const h = sqrt(max(float(1).sub(r2), 0));
    // (spheres this size stand about half a radius proud of the particles' own surface: set the front back by that)
    return { r2, z: vc.z.add(h.mul(radius)).sub(radius.mul(0.5)), chord: h.mul(radius).mul(2) };
  };
  const geo = new THREE.PlaneGeometry(1, 1);
  const preScene = new THREE.Scene(), thickScene = new THREE.Scene();
  // (added up as they are, one to one: the thickness pass has no alpha for additive blending's source factor to read)
  const ADD = { blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquationAlpha: THREE.AddEquation, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor };
  const radii = sources.map(src => uniform(o.radius ?? R * (src.dx / dx)));
  sources.forEach((src, si) => {
    const pos = src.buffers.pos.toAttribute(), vel = (o.stretch || o.thin) && src.buffers.vel ? src.buffers.vel.toAttribute() : null;
    // a lone drop (the liquid thin round it) is drawn small, not as a sphere a cell across
    let rad = radii[si];
    // (o.thin: fast particles, a falling stream's, drawn narrower)
    if (vel && o.thin) rad = rad.mul(mix(float(1), float(o.thin[2]), smoothstep(o.thin[0], o.thin[1], length(vel.xyz))));
    const velS = o.stretch ? vel : null;
    if (src.buffers.cells && src.NX) {
      const cells = storage(src.buffers.cells.value, 'vec4', src.NX * src.NY * src.NZ).toReadOnly(), org = src.U?.origin ?? vec3(...src.origin), d = src.dx;
      const idx = p => { const q = p.sub(org).div(d).floor(); return int(q.x).clamp(0, src.NX - 1).add(int(q.y).clamp(0, src.NY - 1).mul(src.NX)).add(int(q.z).clamp(0, src.NZ - 1).mul(src.NX * src.NY)); };
      rad = rad.mul(mix(float(o.dropScale ?? 0.35), float(1), smoothstep((o.dropDensity ?? [0.15, 0.55])[0], (o.dropDensity ?? [0.15, 0.55])[1], cells.element(idx(pos.xyz)).x)));   // (dropScale 0: lone drops not drawn at all)
    }
    const depthMat = new THREE.MeshBasicNodeMaterial();
    depthMat.vertexNode = sprite(pos, rad, velS);
    const s1 = sphereAt(pos, rad);
    depthMat.colorNode = Fn(() => { If(s1.r2.greaterThan(1), () => { Discard(); }); return vec4(s1.z.negate(), 0, 0, 1); })();
    depthMat.depthNode = viewZToPerspectiveDepth(s1.z, cameraNear, cameraFar);
    const depthMesh = new THREE.Mesh(geo, depthMat); depthMesh.count = src.NP; depthMesh.frustumCulled = false;
    const thickMat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false, ...ADD });
    thickMat.vertexNode = sprite(pos, rad, velS);
    const s2 = sphereAt(pos, rad);
    thickMat.colorNode = Fn(() => { If(s2.r2.greaterThan(1), () => { Discard(); }); return vec4(s2.chord, 0, 0, 1); })();
    const thickMesh = new THREE.Mesh(geo, thickMat); thickMesh.count = src.NP; thickMesh.frustumCulled = false;
    preScene.add(depthMesh); thickScene.add(thickMesh);
  });
  // foam: the whitewater pool's foam (kind 1), wide soft discs, into the second channel
  for (const pool of (Array.isArray(o.foam) ? o.foam : o.foam ? [o.foam] : [])) {
    const fp = pool.buffers.pos.toAttribute(), fk = pool.buffers.kind.toAttribute(), fv = pool.buffers.vel.toAttribute();
    const fm = new THREE.MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false, ...ADD });
    const fr = U.radius.mul(1.1);
    fm.vertexNode = Fn(() => select(fk.equal(1).and(fv.w.greaterThan(0)), sprite(vec4(fp.xyz, 1), fr), vec4(0, 0, -2, 1)))();
    { const q = uv().mul(2).sub(1), r2 = dot(q, q), life = clamp(float(1).sub(fp.w.div(max(fv.w, 0.1))), 0, 1); fm.colorNode = vec4(0, max(float(1).sub(r2), 0).mul(life), 0, 1); }
    const foamMesh = new THREE.Mesh(geo, fm); foamMesh.count = pool.count; foamMesh.frustumCulled = false;
    thickScene.add(foamMesh);
  }

  // ---- smoothing: a narrow-range filter (Truong and Yuksel 2018), across then down, twice. Samples far behind the pixel's
  // depth count as if just behind it (so an edge does not pull the surface back), samples far in front are left out (so a
  // drop in front does not pull it forward); no range weight otherwise, so the surface comes out smooth, not terraced. Its
  // width is a fixed size in the world, narrower where the water is thin (a splash keeps its shape; a body of water is
  // smoothed flat). Background (depth 0) stays background.
  const quad = new THREE.QuadMesh();
  const blurMat = (src, first = false) => {
    const m = new THREE.MeshBasicNodeMaterial();
    m.colorNode = Fn(() => {
      const t = texture(src.texture, screenUV), z0 = t.r.toVar();
      const out = vec4(0, 0, 0, 1).toVar();
      If(z0.greaterThan(0), () => {
        const th = texture(thickRT.texture, screenUV).r, wide = clamp(th.div(U.radius.mul(6)), 0.35, 1);
        // (25 taps, each read between its two texels: eight taps up to three and a half texels apart, each the nearest
        // texel, took a different set of the particles' bumps for each row as the spacing followed the depth, and left them
        // as fine streaks across water seen at a low angle)
        const px = clamp(U.smooth.mul(U.projScale).mul(wide).div(z0), 1, 28), step = px.div(12);
        const sum = float(0).toVar(), wsum = float(0).toVar(), far = U.radius.mul(1.5), near = U.radius.mul(2);
        // (the ranges are measured from the surface's own slope through the pixel, not from its depth: water seen across at
        // a low angle gets much deeper from one row to the next, so measured from the depth the rows above all counted as
        // behind and the rows below as in front, the filter hardly smoothed up and down, and the particles' rows showed as
        // fine horizontal streaks. The slope from half the kernel out either side)
        // (each tap between the two texels it falls between, linearly, unless they are not the same surface: the taps' spacing
        // follows the depth, so with nearest texels each row took a different set of them)
        const texAt = (tx, o) => texture(tx, screenUV.add(U.dir.mul(U.texel).mul(o)));
        const lerpTap = (tx, o, ch) => {
          const p = floor(o), f = o.sub(p), a = texAt(tx, p), b = texAt(tx, p.add(1)), za = a.r, zb = b.r;
          const same = za.greaterThan(0).and(zb.greaterThan(0)).and(abs(za.sub(zb)).lessThan(near));
          return select(same, mix(a[ch], b[ch], f), select(f.lessThan(0.5), a[ch], b[ch]));
        };
        const at = o => lerpTap(src.texture, o, 'r');
        // (the thickness smoothed alongside, in the second channel: raw, it came in rows as the depth did, and the water's
        // tint and refraction, which it sets, streaked)
        const thickAt = o => (first ? texAt(thickRT.texture, o).r : lerpTap(src.texture, o, 'g'));
        const tsum = float(0).toVar();
        // (in inverse depth, which a flat surface's changes evenly across the screen, so the line through the pixel fits a
        // plane seen at any angle; the gentler of the two one-sided slopes, so the far side of an edge does not tilt it)
        const s4 = step.mul(6), zp = at(s4), zm = at(s4.negate()), i0 = float(1).div(z0);
        const gp = select(zp.greaterThan(0), float(1).div(zp).sub(i0).div(s4), float(1e9)), gm = select(zm.greaterThan(0), i0.sub(float(1).div(zm)).div(s4), float(1e9));
        const g = select(abs(gp).lessThan(abs(gm)), gp, gm), slope = select(abs(g).lessThan(1e8), g, float(0)).toVar();
        for (let k = -12; k <= 12; k++) {
          const z = at(step.mul(k)), r = z.sub(float(1).div(max(i0.add(slope.mul(step.mul(k))), 1e-4)));
          const rc = min(r, far), use = z.greaterThan(0).and(r.greaterThan(near.negate()));
          const w = select(use, exp(float(-(k * k) / 48)), float(0));
          sum.addAssign(rc.mul(w)); wsum.addAssign(w); tsum.addAssign(thickAt(step.mul(k)).mul(w));
        }
        out.assign(vec4(z0.add(sum.div(max(wsum, 1e-6))), tsum.div(max(wsum, 1e-6)), 0, 1));
      });
      return out;
    })();
    return m;
  };
  const blurX = blurMat(depthRT, true), blurY = blurMat(blurA), blurX2 = blurMat(blurB), blurY2 = blurMat(blurA);

  // how far inside the boxes' sides a world point is: 0 at a side, 1 a band's width (or more) in, and 1 outside every box. A
  // box is { min, max } or { liquid } (that region's box wherever it has been moved to); `sides` (default all four) says
  // which of its sides meet the host's water (a notch's back is rock: the surface there is the region's own)
  // (clip: for fading out and dropping faces; a box with dither: false only brings the surface to the host's height and tint
  // there, never thins it: the mouth of a notch where the page has cut its own water away, so nothing may show through)
  const edgeOf = (W, scale = 1, clip = false) => {
    let edge = float(1);
    for (const b of o.fadeBoxes ?? []) {
      if (clip && b.dither === false) continue;
      const L = b.liquid, lo = L ? L.U.origin : vec3(...b.min), hi = L ? L.U.origin.add(vec3(L.NX * L.dx, L.NY * L.dx, L.NZ * L.dx)) : vec3(...b.max);
      const dist = { x0: W.x.sub(lo.x), x1: hi.x.sub(W.x), z0: W.z.sub(lo.z), z1: hi.z.sub(W.z) };
      let d = null; for (const sd of b.sides ?? ['x0', 'x1', 'z0', 'z1']) d = d ? min(d, dist[sd]) : dist[sd];
      const inBox = W.x.greaterThan(lo.x).and(W.x.lessThan(hi.x)).and(W.z.greaterThan(lo.z)).and(W.z.lessThan(hi.z));
      edge = select(inBox, min(edge, smoothstep(0, (b.width ?? 0.6) * scale, d)), edge);
    }
    return edge;
  };
  // the host water (o.host: { height(xz) -> its surface's world height, color(W) -> its tint }): toward a box's sides the
  // surface is drawn at the host's height and in its tint, so it meets the water round it with no step and no seam
  const toHost0 = W => (o.host?.height && o.fadeBoxes?.length ? vec3(W.x, mix(o.host.height(W.xz), W.y, edgeOf(W)), W.z) : W);
  // (o.sink: the drawn surface lowered by this much (m), or 'auto': by how far the particles' spheres stand proud of the
  // water they stand for, seen from where the camera is: their radius less half the particles' spacing, less the half radius
  // the sphere's front is already set back along the line of sight (all of it looking straight down, none of it looking
  // across the water), so a region's surface is drawn at its water's level, not a slab above the sea round it)
  const spacing0 = sources[0].spacing ?? sources[0].dx / 2;
  U.sink = uniform(typeof o.sink === 'number' ? o.sink : 0);
  const sunk = !!o.sink;
  const sinkAt = W => (o.sink === 'auto' ? max(U.radius.mul(float(1).sub(abs(normalize(W.sub(cameraPosition)).y).mul(0.5))).sub(spacing0 / 2), 0) : U.sink);
  const toHost = W => toHost0(sunk ? W.sub(vec3(0, sinkAt(W), 0)) : W);

  // ---- the surface: a screen grid lifted onto the smoothed depth. (ndc: y up; texture coordinates: y down)
  const depthTex = texture(blurB.texture), thickTex = texture(thickRT.texture);
  const tc = ndc => vec2(ndc.x.mul(0.5).add(0.5), float(0.5).sub(ndc.y.mul(0.5)));
  const viewPosAt = (ndc, z) => { const v = cameraProjectionMatrixInverse.mul(vec4(ndc, 0.5, 1)); const dir = v.xyz.div(v.w); return dir.mul(z.div(dir.z.negate())); };
  // the smoothed depth at a point between its texels: bilinear among the four nearest that lie on the same surface as the
  // nearest of them (within three radii of it; background left out), so a surface seen across at a low angle, its depth
  // changing a lot from one row of texels to the next, comes out smooth instead of in steps one texel tall (nearest
  // sampling of the passes' lower resolution drew those steps as fine horizontal streaks), and edges stay sharp
  const depthAndThick = ndc => {
    const st = tc(ndc).div(U.texel).sub(0.5), b = floor(st), f = st.sub(b);
    const tx = (a, c) => depthTex.sample(b.add(vec2(a + 0.5, c + 0.5)).mul(U.texel));
    const t00 = tx(0, 0), t10 = tx(1, 0), t01 = tx(0, 1), t11 = tx(1, 1), z00 = t00.r, z10 = t10.r, z01 = t01.r, z11 = t11.r;
    const zr = select(f.x.lessThan(0.5), select(f.y.lessThan(0.5), z00, z01), select(f.y.lessThan(0.5), z10, z11));
    const tol = U.radius.mul(3), wt = (z, w) => select(z.greaterThan(0).and(abs(z.sub(zr)).lessThan(tol)), w, float(0));
    const fx = f.x, fy = f.y, gx = float(1).sub(fx), gy = float(1).sub(fy);
    const w00 = wt(z00, gx.mul(gy)), w10 = wt(z10, fx.mul(gy)), w01 = wt(z01, gx.mul(fy)), w11 = wt(z11, fx.mul(fy)), ws = w00.add(w10).add(w01).add(w11);
    const ok = zr.greaterThan(0).and(ws.greaterThan(1e-6)), iw = float(1).div(max(ws, 1e-6));
    return vec2(select(ok, z00.mul(w00).add(z10.mul(w10)).add(z01.mul(w01)).add(z11.mul(w11)).mul(iw), zr), select(ok, t00.g.mul(w00).add(t10.g.mul(w10)).add(t01.g.mul(w01)).add(t11.g.mul(w11)).mul(iw), float(0)));
  };
  const zAt = ndc => depthAndThick(ndc).x;
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: o.roughness ?? 0.03, metalness: 0, transparent: true, depthWrite: true });
  // (over the host's water, outside the own boxes: where the region's water lies within `margin` of the host's surface it
  // is drawn on that surface (where the host, drawn a hair nearer, shows), and where it stands higher it rises out of it,
  // reaching its own height `margin` further up: the water coming out of the sea at a crest or up a piling joins it
  // smoothly, and the region's own small unevenness never shows as patches. s: how far it has risen, 0 to 1)
  const ownAt = W => { let own = null; for (const b of o.over?.own ?? []) { const inB = W.x.greaterThan(b.min[0]).and(W.x.lessThan(b.max[0])).and(W.z.greaterThan(b.min[2])).and(W.z.lessThan(b.max[2])).and(W.y.greaterThan(b.min[1])).and(W.y.lessThan(b.max[1])); own = own ? own.or(inB) : inB; } return own; };
  const overMap = W => {
    if (!(o.over && o.host?.height)) return { W, s: float(1) };
    const m = float(o.over.margin ?? 0.08), h = o.host.height(W.xz), above = W.y.sub(h), own = ownAt(W);
    // (and toward the sides it shares with the host it lies on the host's surface whatever its height: there it is the sea
    // by construction, and its own edge (a lip of particles along the side) never shows)
    const s0 = smoothstep(m, m.mul(2), above).mul(o.fadeBoxes?.length ? edgeOf(W, 1, true) : float(1)), s = own ? select(own, float(1), s0) : s0;
    // (lying on the host it is drawn a little under it, `under` metres, so the host's own drawing covers it whatever small
    // differences the two have)
    const under = float(o.over.under ?? 0.06).mul(float(1).sub(s));
    return { W: vec3(W.x, h.add(max(above, 0).mul(s)).sub(under).add(own ? select(own, above.min(0), float(0)) : float(0)), W.z), s };
  };
  // (the drawn point kept on the line of sight through it: moved along it to where that line meets the height overMap gives,
  // so the depth it writes is what a surface at that height would have there; moved straight down instead, the point left
  // its pixel's line of sight and its depth said little about which surface was nearer)
  const onRay = (W, y) => {
    const d = normalize(W.sub(cameraPosition)), t = y.sub(cameraPosition.y).div(d.y);
    return select(abs(d.y).greaterThan(1e-3).and(t.greaterThan(0)), cameraPosition.add(d.mul(t)), W);
  };
  const overPlace = W => { const om = overMap(W); return o.over && o.host?.height ? onRay(W, om.W.y) : W; };
  // (o.edge: a vertex off the water takes the depth of the water a cell or so from it, so the cells across its outline
  // are drawn and the outline is cut per pixel (below); left a million metres off, as without edge, such a cell's
  // triangles were clipped away whole and the outline came out in steps of the mesh's cells)
  U.cell = uniform(new THREE.Vector2(1 / 128, 1 / 128));
  const filled = (ndc, z0, step = U.cell) => {
    const z = z0.toVar();
    If(z.lessThanEqual(0), () => {
      const best = float(1e9).toVar();
      for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1], [2, 0], [-2, 0], [0, 2], [0, -2]]) {
        const zt = zAt(ndc.add(step.mul(vec2(a, b))));
        If(zt.greaterThan(0).and(zt.lessThan(best)), () => { best.assign(zt); });
      }
      If(best.lessThan(1e8), () => { z.assign(best); });
    });
    return z;
  };
  mat.positionNode = Fn(() => {
    const ndc = positionGeometry.xy.mul(2), z = o.edge ? filled(ndc, zAt(ndc)) : zAt(ndc);
    const vp = select(z.greaterThan(0), viewPosAt(ndc, z), vec3(0, 0, -1e6));
    return overPlace(toHost(cameraWorldMatrix.mul(vec4(vp, 1)).xyz));
  })();
  // per pixel: the point, and the normal from the smoothed depth (the smaller step either side, so edges stay sharp), in
  // view space
  // (o.edge: the point of the water each pixel shows is the one the mesh brought there: the grid's own place, carried down
  // with the vertices by sink, host and over, not the pixel's. So the outline is cut per pixel wherever the surface has been
  // moved to, and a lowered surface's top edge is the water's own, not the moved mesh's cells)
  // (and a pixel just off the water, a texel or two, takes the depth of the water next to it, so the outline can be drawn
  // where the water's coverage says, outside the texels as well as inside them)
  const zAtF = o.edge ? n => Fn(() => filled(n, zAt(n), U.texel.mul(2)))() : zAt;
  const ndcF = o.edge ? varying(positionGeometry.xy.mul(2)) : vec2(screenUV.x.mul(2).sub(1), float(1).sub(screenUV.y.mul(2))), zF = zAtF(ndcF), P = viewPosAt(ndcF, zF);
  const ex = U.texel.x.mul(2), ey = U.texel.y.mul(2);
  const at = (ox, oy) => { const n = ndcF.add(vec2(ox, oy)); return viewPosAt(n, zAtF(n)); };
  const pr = at(ex, 0), pl = at(ex.negate(), 0), pu = at(0, ey), pd = at(0, ey.negate());
  // (central differences where the surface is smooth; at an edge, where the step one side is much bigger than the other
  // (the second difference large), the smaller step, so edges stay sharp. Taking the smaller step everywhere flipped from
  // one side to the other with every ripple of curvature, and the normals, and the reflections at a low angle, came out in
  // rows)
  const side = (a, b) => {
    const fwd = a.sub(P), bwd = P.sub(b), small = select(abs(fwd.z).lessThan(abs(bwd.z)), fwd, bwd), jump = abs(fwd.z.sub(bwd.z));
    return mix(fwd.add(bwd).mul(0.5), small, smoothstep(U.radius.mul(0.5), U.radius.mul(2), jump));
  };
  const ddx = side(pr, pl), ddy = side(pu, pd);
  let N = normalize(ddx.cross(ddy)), Pd = P;
  if (sunk && !(o.host?.height && o.fadeBoxes?.length)) Pd = cameraViewMatrix.mul(vec4(toHost(cameraWorldMatrix.mul(vec4(P, 1)).xyz), 1)).xyz;
  if (o.host?.height && o.fadeBoxes?.length) {
    const Wp = cameraWorldMatrix.mul(vec4(P, 1)).xyz, e = edgeOf(Wp);
    Pd = cameraViewMatrix.mul(vec4(toHost(Wp), 1)).xyz;
    N = normalize(mix(cameraViewMatrix.mul(vec4(0, 1, 0, 0)).xyz, N, e));
  }
  mat.normalNode = N;
  // (over the host's water: drawn where overMap puts it; its normal the host's (up) until it has risen)
  if (o.over && o.host?.height) {
    const Wp = cameraWorldMatrix.mul(vec4(P, 1)).xyz, om = overMap(toHost(Wp));
    Pd = cameraViewMatrix.mul(vec4(onRay(Wp, om.W.y), 1)).xyz;
    N = normalize(mix(cameraViewMatrix.mul(vec4(0, 1, 0, 0)).xyz, N, om.s));
    mat.normalNode = N;
  }
  // (o.edge: how much of a disc `width` across round the point is water (24 taps on a sunflower spiral of the water's
  // thickness, filtered between its texels, a particle's diameter of it or more counting as all water: so the outline falls
  // between texels, not on them, and does not follow every particle's rim), and which way the water lies: the outline is drawn where it is a half, so the particles'
  // bumps and the lattice's steps, narrower than the disc, are smoothed away, and a straight side stays where it is. Over
  // the width in from it, the normal turns out toward the outline in the surface's own plane, `lip` of the way at the
  // outline: the rounded edge a puddle has where it comes down to what it lies on. With o.floor, only on the film lying
  // on it: water in the air has no such edge, and its outline is its silhouette, where its own normal already turns
  // away; turned further, it reflected what is beside it, the dark room, a black line round a falling column)
  // (o.floor: { y, depth }: water lying on a floor at height y, within `depth` of it, is a film on it, as flat as it is:
  // its normal the floor's (up), not the bumps the particles' spheres leave in a layer one or two particles deep, which
  // at a low angle broke its reflection into rows. Deeper water keeps its own; between the two, a blend)
  // (and a film's two faces are parallel: what is under it is seen through it unbent)
  let film = null;
  if (o.floor) {
    const Wf = cameraWorldMatrix.mul(vec4(P, 1)).xyz, depthF = o.floor.depth ?? 2 * R;
    const hf = (sunk ? Wf.y.sub(sinkAt(Wf)) : Wf.y).sub(o.floor.y ?? 0);
    film = float(1).sub(smoothstep(depthF * 0.5, depthF, hf));
    N = normalize(mix(N, cameraViewMatrix.mul(vec4(0, 1, 0, 0)).xyz, film)); mat.normalNode = N;
  }
  let cover = null;
  if (o.edge) {
    U.edgeWidth = uniform(o.edge.width ?? 2 * dx);
    const uv0 = tc(ndcF), rT0 = clamp(U.edgeWidth.mul(0.5).mul(U.projScale).div(max(zF, 1e-4)), 1, 24);
    const spiral = n => { const out = []; for (let k = 0; k < n; k++) { const rr = Math.sqrt((k + 0.5) / n), th = k * 2.399963; out.push([Math.cos(th) * rr, Math.sin(th) * rr]); } return out; };
    const tapT = (d, r) => thickTex.sample(uv0.add(vec2(d[0], d[1]).mul(r).mul(U.texel))).r;
    const cm = Fn(() => {
      // (the disc narrower round water that is thin everywhere near it, a stream or a lone drop, as the smoothing is: there
      // the disc would be mostly empty and the water eaten away. The most water any of 12 taps sees says which)
      const most = float(0).toVar();
      for (const d of spiral(12)) most.assign(max(most, tapT(d, rT0)));
      const rT = max(rT0.mul(clamp(most.div(U.radius.mul(6)), 0.2, 1)), 1), acc = vec3(0).toVar();
      for (const d of spiral(24)) {
        const inside = clamp(tapT(d, rT).div(U.radius.mul(2)), 0, 1);
        acc.addAssign(vec3(1 / 24, d[0], d[1]).mul(inside));
      }
      return acc;
    })();
    const c = cm.x, m = cm.yz;
    cover = c;
    const out = vec2(m.x, m.y.negate()).negate(), ol = length(out);
    // (the outward direction on the screen, as a direction in the surface's plane: the ray a little way out from the
    // pixel's, met with the plane through the point)
    const r1 = viewPosAt(ndcF.add(out.div(max(ol, 1e-6)).mul(U.texel.mul(2))), float(1)), dn = dot(r1, N);
    const T = normalize(r1.mul(dot(P, N).div(select(abs(dn).greaterThan(1e-6), dn, float(1e-6)))).sub(P));
    const lip0 = float(1).sub(smoothstep(0.5, 0.95, c)).mul(o.edge.lip ?? 0.7).mul(select(ol.greaterThan(0.05).and(abs(dn).greaterThan(1e-6)), float(1), float(0)));
    const lip = film ? lip0.mul(film) : lip0;
    N = normalize(mix(N, T, lip)); mat.normalNode = N;
  }
  mat.depthNode = viewZToPerspectiveDepth(Pd.z, cameraNear, cameraFar);
  const thick = depthAndThick(ndcF).y, foam = clamp(thickTex.sample(o.edge ? tc(ndcF) : screenUV).g.mul(U.foamBright), 0, 1);
  // (o.normal({ W, N }) -> N: the page's own detail on the surface's normal, both in view space, W the world point: grains
  // on a heap of sand, a ripple pattern; none by default)
  if (o.normal) { N = o.normal({ W: cameraWorldMatrix.mul(vec4(P, 1)).xyz, N }); mat.normalNode = N; }
  // what is behind, bent by the normal and the thickness, dimmed and tinted by the water it crosses
  const bend = film ? U.refraction.mul(float(1).sub(film)) : U.refraction;
  // (o.refractionDepth: the most water, m, the bending counts: seen across a spread layer near the floor the line of sight
  // crosses metres of it, which bent it to what stands far above the water)
  const behind = viewportSharedTexture(clamp(screenUV.add(N.xy.mul(vec2(1, -1)).mul(bend).mul(min(thick, o.refractionDepth ?? 1.5))), 0, 1)).rgb;
  const trans = exp(U.absorption.mul(thick).negate());
  const ndv = clamp(dot(N, normalize(P.negate())), 0, 1), fres = float(0.02).add(float(0.98).mul(pow(float(1).sub(ndv), 5)));
  // fading out, by a dither that temporal anti-aliasing turns into a blend: where the water is thin (o.fadeThin: [from, to]
  // metres of it; a page's own shallow water draws films), and near the sides of the boxes given (o.fadeBoxes: [{ min, max,
  // width }]: regions set into other water, so no edge shows where they meet it)
  let keep = float(1);
  if (o.fadeThin) keep = keep.mul(smoothstep(o.fadeThin[0], o.fadeThin[1], thick.add(foam.mul(0.05))));
  // (with a host, the last third of the band fades: by then the surface is at the host's height and in its tint)
  if (o.fadeBoxes?.length) keep = keep.mul(edgeOf(cameraWorldMatrix.mul(vec4(P, 1)).xyz, o.host ? 0.35 : 1, true));
  // (o.mask(W): a TSL weight of a world point, 0 to 1: where the region is shown at all, faded out by the same dither: the
  // water a region keeps about one rock, its own reflected waves out in open water left to the page's sea)
  if (o.mask) keep = keep.mul(clamp(o.mask(cameraWorldMatrix.mul(vec4(P, 1)).xyz), 0, 1));
  const dither = Fn(() => { const q = screenUV.mul(screenSize).add(float(U.frame).mul(vec2(5.588238, 7.31))); return q.x.mul(0.06711056).add(q.y.mul(0.00583715)).fract().mul(52.9829189).fract(); })();
  mat.colorNode = Fn(() => {
    If(zF.lessThanEqual(0), () => { Discard(); });
    if (cover) If(cover.lessThan(0.5), () => { Discard(); });
    if (o.fadeThin || o.fadeBoxes?.length || o.mask) If(keep.lessThan(dither.mul(0.98).add(0.01)), () => { Discard(); });
    // (a region set into water: its particles' own faces under the host's surface near the sides it shares with that water
    // are not surfaces at all (the water goes on past them); left in, pulled up to the host's height, they drew as skirts and
    // a raised slab seen from above)
    if (o.host?.height && o.fadeBoxes?.length) {
      const Wp = cameraWorldMatrix.mul(vec4(P, 1)).xyz;
      If(edgeOf(Wp, 1, true).lessThan(0.999).and(Wp.y.lessThan(o.host.height(Wp.xz).sub(U.radius.mul(1.5)))), () => { Discard(); });
    }
    // (o.over: the host's water stays drawn over the whole region and this surface shows only where the region's water stands
    // clear of it, by `margin` metres (faded in over as much again): crests that climb a piling, the swell surging into a
    // notch, splashes; no seam can show, since the water round about is the host's. Inside the `own` boxes (a notch's slot,
    // where the page cuts its host away) it shows in full)
    if (o.over && o.host?.height) {
      // (well under the host's surface it is hidden anyway: not drawn at all)
      const Wp = cameraWorldMatrix.mul(vec4(P, 1)).xyz, own = ownAt(Wp), notOwn = own ? own.not() : float(1).greaterThan(0), hW = o.host.height(Wp.xz), above = toHost(Wp).y.sub(hW);
      If(notOwn.and(above.lessThan(float(o.over.margin ?? 0.08).negate().mul(2))), () => { Discard(); });
      // (nor where the water itself lies deeper under the host's surface than `under`, wherever toward the sides it is drawn: it
      // would be drawn at that depth by moving it along its line of sight, toward the camera, out of the region's footprint to
      // where the host's water may stand lower, and the region's side faces showed there as dark fins and upturned edges at
      // low angles)
      If(notOwn.and((sunk ? Wp.y.sub(sinkAt(Wp)) : Wp.y).lessThan(hW.sub(float(o.over.under ?? 0.06)))), () => { Discard(); });
    }
    const tint0 = o.host?.color && o.fadeBoxes?.length ? (() => { const Wp = cameraWorldMatrix.mul(vec4(P, 1)).xyz; return mix(o.host.color(Wp), U.tint, edgeOf(Wp)); })() : U.tint;
    // (o.colorAt({ W, thick, tint }) -> the surface's colour at a world point, given its thickness (m of material through
    // it) and the tint it would have had: a heap's grains and the darker sand where it lies packed; none by default)
    const tint = o.colorAt ? o.colorAt({ W: cameraWorldMatrix.mul(vec4(P, 1)).xyz, thick, tint: tint0 }) : tint0;
    return vec4(mix(tint, vec3(...(o.foamColor ?? [0.9, 0.92, 0.95])), foam), 1);
  })();
  mat.emissiveNode = behind.mul(trans).mul(float(1).sub(fres)).mul(float(1).sub(foam));
  mat.roughnessNode = mix(float(o.roughness ?? 0.03), float(0.6), foam);
  let grid = null, mesh = null;
  const makeGrid = (w, h) => {
    const g = o.grid ?? 4, nx = Math.max(2, Math.ceil(w / g)), ny = Math.max(2, Math.ceil(h / g));
    grid?.dispose(); grid = new THREE.PlaneGeometry(1, 1, nx, ny);
    U.cell.value.set(2 / nx, 2 / ny);
    if (mesh) mesh.geometry = grid;
  };
  makeGrid(256, 256);
  mesh = new THREE.Mesh(grid, mat); mesh.frustumCulled = false; mesh.name = 'liquid_surface'; mesh.renderOrder = 10;

  let W = 0, H = 0;
  function setSize(w, h) {
    W = Math.max(1, Math.round(w * scale)); H = Math.max(1, Math.round(h * scale));
    for (const rt of [depthRT, thickRT, blurA, blurB]) rt.setSize(W, H);
    U.texel.value.set(1 / W, 1 / H);
    makeGrid(w, h);
  }
  const size = new THREE.Vector2();
  function update(camera) {
    renderer.getDrawingBufferSize(size);
    if (Math.round(size.x * scale) !== W || Math.round(size.y * scale) !== H) setSize(size.x, size.y);
    // pixels per metre at 1 m (for the filter's width), from the projection
    U.projScale.value = camera.projectionMatrix.elements[5] * H * 0.5;
    const prevRT = renderer.getRenderTarget(), prevClear = renderer.getClearColor(new THREE.Color()), prevAlpha = renderer.getClearAlpha(), prevAuto = renderer.autoClear;
    renderer.autoClear = true;
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(depthRT); renderer.render(preScene, camera);
    renderer.setRenderTarget(thickRT); renderer.render(thickScene, camera);
    U.dir.value.set(1, 0); quad.material = blurX; renderer.setRenderTarget(blurA); quad.render(renderer);
    U.dir.value.set(0, 1); quad.material = blurY; renderer.setRenderTarget(blurB); quad.render(renderer);
    if ((o.iterations ?? 2) > 1) {
      U.dir.value.set(1, 0); quad.material = blurX2; renderer.setRenderTarget(blurA); quad.render(renderer);
      U.dir.value.set(0, 1); quad.material = blurY2; renderer.setRenderTarget(blurB); quad.render(renderer);
    }
    U.frame.value = (U.frame.value + 1) % 64;
    renderer.setRenderTarget(prevRT); renderer.setClearColor(prevClear, prevAlpha); renderer.autoClear = prevAuto;
  }
  return { mesh, update, setSize, U, targets: { depth: depthRT, thickness: thickRT, smoothed: blurB } };
}

// Drawing whitewater (a pool from daedala/solvers/liquid-whitewater): discs facing the camera, spray stretched along its
// velocity, foam wider and fading with age, bubbles small. Opaque with a stochastic edge (it softens under temporal
// anti-aliasing), so bubbles show through the surface's refraction and everything casts into depth for reflections.
// whitewaterMesh(pool, { radius (m), color ([r, g, b] or a TSL node), emissive (share of the colour it glows) }) -> { mesh, material }
export function whitewaterMesh(pool, o = {}) {
  const r = uniform(o.radius ?? 0.006);
  const p = pool.buffers.pos.toAttribute(), v = pool.buffers.vel.toAttribute(), k = pool.buffers.kind.toAttribute();
  const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.45, metalness: 0 });
  const alive = v.w.greaterThan(0), age = clamp(p.w.div(max(v.w, 0.05)), 0, 1);
  m.vertexNode = Fn(() => {
    const vc = cameraViewMatrix.mul(vec4(p.xyz, 1)).xyz, q = uv().mul(2).sub(1);
    const size = select(k.lessThan(0.5), r, select(k.lessThan(1.5), r.mul(2.2).mul(float(1).sub(age.mul(0.5))), r.mul(0.7)));
    // spray: along its velocity on screen, longer the faster it goes
    const vv = cameraViewMatrix.mul(vec4(v.xyz, 0)).xyz.xy, sp = length(vv), dir = select(sp.greaterThan(1e-3), vv.div(max(sp, 1e-3)), vec2(0, 1));
    const stretch = select(k.lessThan(0.5), clamp(sp.mul(0.012).div(size), 1, 6), float(1));
    const side = vec2(dir.y.negate(), dir.x), off = dir.mul(q.y.mul(size).mul(stretch)).add(side.mul(q.x.mul(size)));
    return select(alive, cameraProjectionMatrix.mul(vec4(vc.add(vec3(off, 0)), 1)), vec4(0, 0, -2, 1));
  })();
  const q = uv().mul(2).sub(1), mask = max(float(1).sub(dot(q, q)), 0);
  // a stochastic edge: keep the pixel with a chance that falls off toward the rim (and, for foam, with age)
  const keep = mask.mul(select(k.lessThan(1.5).and(k.greaterThan(0.5)), float(1).sub(age.mul(0.8)), float(1)));
  const noise = Fn(() => { const s = screenUV.mul(screenSize); return s.x.mul(0.06711056).add(s.y.mul(0.00583715)).fract().mul(52.9829189).fract(); })();
  const col = Array.isArray(o.color) ? vec3(...o.color) : (o.color ?? vec3(0.92, 0.95, 0.97));
  m.colorNode = Fn(() => { If(keep.lessThan(noise.mul(0.9).add(0.05)), () => { Discard(); }); return vec4(col, 1); })();
  if (o.emissive) m.emissiveNode = col.mul(o.emissive);   // (a little light of its own: spray at night catches more than a flat disc does)
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), m); mesh.count = pool.count; mesh.frustumCulled = false; mesh.name = 'whitewater';
  return { mesh, material: m, U: { radius: r } };
}

// Drops: the liquid's own particles where there is little liquid round them (spray, a sheet breaking up, the tail of a
// stream), drawn as short streaks along their velocity, lit by the scene (additive, a little light of their own), as rain
// and spray are. With a surface that leaves lone drops out (dropScale 0), drops are streaks and bodies of water a surface.
// dropletMesh(liquid, { below (density share under which a particle is a drop, 0.45), width (m), stretch (s), maxLen (m),
//   color, emissive, opacity }) -> { mesh, material }
export function dropletMesh(liquid, o = {}) {
  const pos = liquid.buffers.pos.toAttribute(), vel = liquid.buffers.vel.toAttribute();
  const cells = storage(liquid.buffers.cells.value, 'vec4', liquid.NX * liquid.NY * liquid.NZ).toReadOnly(), org = liquid.U?.origin ?? vec3(...liquid.origin), d = liquid.dx;
  const idx = p => { const q = p.sub(org).div(d).floor(); return int(q.x).clamp(0, liquid.NX - 1).add(int(q.y).clamp(0, liquid.NY - 1).mul(liquid.NX)).add(int(q.z).clamp(0, liquid.NZ - 1).mul(liquid.NX * liquid.NY)); };
  const width = o.width ?? liquid.dx * 0.18, stretch = o.stretch ?? 0.03, maxLen = o.maxLen ?? liquid.dx * 2;
  const m = new THREE.MeshStandardNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, roughness: 0.25, metalness: 0 });
  const isDrop = pos.w.greaterThan(0.5).and(cells.element(idx(pos.xyz)).x.lessThan(o.below ?? 0.45)).and(length(vel.xyz).greaterThan(0.25));
  m.vertexNode = Fn(() => {
    const p = pos.xyz, v = vel.xyz, sp = length(v), axis = select(sp.greaterThan(1e-3), v.div(max(sp, 1e-3)), vec3(0, 1, 0));
    const side = normalize(cross(axis, normalize(cameraPosition.sub(p))));
    const len = clamp(sp.mul(stretch), width * 1.5, maxLen), q = uv();
    const world = p.add(side.mul(q.x.sub(0.5).mul(width))).add(axis.mul(q.y.sub(0.5).mul(len)));
    return select(isDrop, cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(world, 1))), vec4(0, 0, -2, 1));
  })();
  const fade = smoothstep(0.5, 0.15, abs(uv().x.sub(0.5))).mul(smoothstep(0.5, 0.2, abs(uv().y.sub(0.5))));
  const col = vec3(...(o.color ?? [0.85, 0.9, 1.0]));
  m.colorNode = col; m.opacityNode = fade.mul(o.opacity ?? 0.45); m.emissiveNode = col.mul(o.emissive ?? 0.08).mul(fade);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), m); mesh.count = liquid.NP; mesh.frustumCulled = false; mesh.name = 'liquid_drops';
  return { mesh, material: m };
}
