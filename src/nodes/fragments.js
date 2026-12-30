// Fragments of a cracked solid for a page (three.js TSL): the pieces daedala/solvers/mpm-fragments meshed, drawn with their
// outer skin as the object's surface and their fracture faces as the inside of the material, from each vertex's place in
// the rest shape (so the inside is the same stuff wherever a crack happens to open it):
//   wood      fresh wood, lighter than the weathered face: end grain, darker, shows its growth rings, and its pores and rays
//             where the look has them (look.pores, look.rays: oak), where a face looks along the grain; torn fibre bundles
//             in relief where it runs along it (splinters: ridges along the grain, darker in the grooves, rough)
//   concrete  grey cement paste with the aggregate in it (stones 4-16 mm, darker and glossier where a crack split them),
//             paler where fresh, and the air voids a break opens (dark pits, 0.5-2 mm); on its cast face, bugholes (the
//             air trapped against the mould: pits 1-3 mm, in patches)
//   ceramic   a glazed white skin (smooth, a clear coat) over a matte white body; where a break crosses the glaze, its
//             thickness (look.glazeDepth) shows as a glassy band along the edge (with o.depth)
//   ice       clear ice; its fracture faces clear too, frosted in patches (light turned back by the crack's surface) and
//             white along their edges; white and opaque where the blow crushed it (with o.crush). Drawn see-through (with
//             maps), both sides of each piece, so the far breaks show through the clear body, and as solid as Fresnel's
//             reflectance makes it where it is seen at a slant
//   clay      wet clay: the inside a little darker and shinier where it was torn, its sand grains standing out
//   stone     granite: grey with feldspar, quartz and mica grains
//
// fragmentGeometry(mesh, THREE) -> BufferGeometry (position = rest, normal, restPos, crack, piece) from mpm-fragments' mesh;
//   mesh.depth (optional, a float per vertex): how far below the object's skin it lies at rest (m), for the glaze's band;
//   mesh.arrive (optional, a float per vertex): when the crack reached it (fragmentMaterial's front), with which the
//   geometry also gets skinNormal, each vertex's normal from the outer skin's triangles alone (its own where it has none);
//   mesh.gone (optional, with arrive): when the material there eroded away (fragmentMaterial's front.gone)
// fragmentMaterial(THREE, look, { grainAxis: [x, y, z] (wood), skin }) -> a node material; look: mpm-solid-materials' look
//   depth: true: the geometry has mesh.depth (ceramic's glaze band)
//   crush: { at: [x, y, z] (rest frame), radius (m), show (a uniform 0..1: 1 once the blow has landed) } (ice)
//   front: { time (a uniform) }: the geometry has arrive (fragmentGeometry's mesh.arrive: when the crack reached each
//   vertex, on time's clock): each place of a fracture face is drawn as a break only once its crack has come, and until
//   then as the skin, with the skin's own normal (so no line shows where it will break); in ice, which is seen through,
//   a fracture face inside the solid (crack 1 at its corners) is not drawn at all until then; and crush shows on each
//   vertex from its own arrival instead of crush.show. front.gone: true: the geometry has gone (mesh.gone), and nothing is
//   drawn of a surface from when the material there eroded (its time between its vertices'), so a chunk of eroded
//   material goes as its particles did and the crater deepens as they go
//   origin: [x, y, z]: where the geometry's rest frame has its origin in the frame the look, its maps and crush are given
//   in (a solver's own frame against the page's): the same place of the object then looks the same in both
// fragmentLook(look, X, n, crack, o) -> { color, rough, metal, bump, ... }: the look alone as TSL nodes, for a compute pass
//   (o.depth there: a float node; o.aa: false)
//   skin: { S (mpm-solid's particle buffer), rest (instancedArray of the particles' rest positions, vec4), row }: the
//   vertices follow the live solver on the GPU (x = sum w (x_p + F_p (X - X_p)), the normal turned by F's cofactor), from
//   the attributes skin (vec4 of particle indices, as floats) and weight (vec4)
//   pose: { xf (instancedArray of 2 vec4 per piece: position + scale, rotation quaternion), residualScale (uniform, m) }: a
//   baked shot played on the GPU: each vertex is x = t + s R (X + r), X its rest position, (t, s, R) its piece's (the
//   attribute piece), r its own displacement from the piece's rigid motion (the attribute residual, normalised int8 x
//   residualScale; zero for pieces that do not bend), the normal turned by R. Per frame only the pieces' transforms (and
//   the bending pieces' residuals) change, and nothing is recomputed on the CPU. With blend: { mix (uniform 0..1),
//   residualScale1 (uniform) }, xf holds 4 vec4 per piece (two frames' transforms) and the geometry a second residual
//   attribute (residual1): each vertex is drawn on the straight line between its places at the two frames, x = (1 - a) x0
//   + a x1 (its normal likewise), so a piece that bends and turns between kept frames neither swings nor flickers.
//   With normals: true the geometry also carries bentNormal, the normal each vertex has once displaced by r (a piece handed
//   over bent), which is what the light falls on; the look is still laid by the rest normal.
//   maps: { outer, inner }: photographed materials (each a set of maps { map, normalMap, orm }, three.js textures, e.g.
//   Poly Haven's, with how to lay it: { set, scale (m a tile), frame ([e0, e1, e2], default the axes; wood: the grain's),
//   along ('u' | 'v': the texture's axis the frame's first runs along), box ({ min, max }: instead of tiling, each face
//   of the box spans rect ([u0, v0, u1, v1]) of the texture, its longer side along u), tint (the colour its mean is
//   brought to; default its own), mean (its colour's mean, linear), chroma (0: only its light and shade, in the tint's
//   colour; 1: its own colours), contrast (how much of its departures from its mean stay: 1 as photographed), normal (how
//   much of its normal map) }), laid on by the rest position (triplanar), so a
//   piece's faces are where they were in the whole. outer: the object's surface (wood: the side grain; its end grain stays
//   the rings drawn here); inner: the fracture faces (wood: torn fibres in the outer's colour, without an inner set).
//   Without maps, or for what a set leaves out, the procedural look above.
import {
  Fn, float, int, vec3, vec4, attribute, mix, smoothstep, abs, dot, normalize, cross, fract, floor, length, max, min, select,
  mx_noise_float, mx_worley_noise_float, positionLocal, normalLocal, transformNormalToView, hash, clamp, pow, sign, texture, vec2,
  atan, fwidth, dFdx, dFdy, positionView, normalView, positionViewDirection, faceDirection, step, If, Discard, varying,
} from 'three/tsl';
import { woodGrain } from './wood.js';

const v3 = c => vec3(...c);

export function fragmentGeometry(mesh, THREE) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(mesh.position), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(Float32Array.from(mesh.normal), 3));
  g.setAttribute('restPos', new THREE.BufferAttribute(mesh.position, 3));
  if (mesh.arrive) {
    // (crack, piece, arrive and skinNormal in one interleaved buffer: a pipeline may bind at most 8 vertex buffers, and a
    // posed mesh with its glaze's depth already binds 8 with crack and piece apart)
    // (and gone, mesh.gone, the seventh when there is one)
    const V = mesh.crack.length, sn = skinNormals(mesh.position, mesh.normal, mesh.index, mesh.crack), S = mesh.gone ? 7 : 6, A = new Float32Array(V * S);
    for (let v = 0; v < V; v++) { A[v * S] = mesh.crack[v]; A[v * S + 1] = mesh.piece[v]; A[v * S + 2] = mesh.arrive[v]; A[v * S + 3] = sn[v * 3]; A[v * S + 4] = sn[v * 3 + 1]; A[v * S + 5] = sn[v * 3 + 2]; if (mesh.gone) A[v * S + 6] = mesh.gone[v]; }
    const ib = new THREE.InterleavedBuffer(A, S);
    g.setAttribute('crack', new THREE.InterleavedBufferAttribute(ib, 1, 0)); g.setAttribute('piece', new THREE.InterleavedBufferAttribute(ib, 1, 1));
    g.setAttribute('arrive', new THREE.InterleavedBufferAttribute(ib, 1, 2)); g.setAttribute('skinNormal', new THREE.InterleavedBufferAttribute(ib, 3, 3));
    if (mesh.gone) g.setAttribute('gone', new THREE.InterleavedBufferAttribute(ib, 1, 6));
  } else {
    g.setAttribute('crack', new THREE.BufferAttribute(mesh.crack, 1));
    g.setAttribute('piece', new THREE.BufferAttribute(Float32Array.from(mesh.piece), 1));
  }
  // (how far below the object's skin each vertex lies at rest, m, where the page knows its shape: the glaze's band)
  if (mesh.depth) g.setAttribute('skinDepth', new THREE.BufferAttribute(Float32Array.from(mesh.depth), 1));
  if (mesh.skin) {
    g.setAttribute('skin', new THREE.BufferAttribute(Float32Array.from(mesh.skin), 4));
    g.setAttribute('weight', new THREE.BufferAttribute(mesh.weight, 4));
  }
  g.setIndex(new THREE.BufferAttribute(Uint32Array.from(mesh.index), 1));   // (a copy: a page may rewrite it to hide triangles)
  g.computeBoundingSphere();
  return g;
}

const LUM = [0.2126, 0.7152, 0.0722];
const lin = c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
// one photographed set over a surface: its colour, roughness, ambient occlusion and the normal it bends n to (object
// space), sampled on the three planes of a frame and blended by the normal (triplanar), from the rest position X
function laid(L, X, n) {
  const fr = L.frame ?? [[1, 0, 0], [0, 1, 0], [0, 0, 1]], e = fr.map(v3), set = L.set;
  const c = e.map(a => dot(X, a)), nf = vec3(dot(n, e[0]), dot(n, e[1]), dot(n, e[2]));
  const w0 = pow(abs(nf), vec3(4)), w = w0.div(w0.x.add(w0.y).add(w0.z).add(1e-6));
  // each plane's (u, v) and which frame axes they run along
  let planes;
  if (L.box) {
    const lo = L.box.min, hi = L.box.max, dims = [0, 1, 2].map(i => Math.max(1e-6, hi[i] - lo[i])), r = L.rect ?? [0, 0, 1, 1];
    const q = i => c[i].sub(lo[i]).div(dims[i]);
    const pl = (i, j) => (dims[i] >= dims[j] ? [i, j] : [j, i]);
    planes = [pl(1, 2), pl(0, 2), pl(0, 1)].map(([i, j]) => ({ uv: vec2(q(i).mul(r[2] - r[0]).add(r[0]), q(j).mul(r[3] - r[1]).add(r[1])), ax: [i, j] }));
  } else {
    const s = L.scale ?? 1, v = L.along === 'v';
    const pl = (i, j) => (v && (i === 0) ? [j, i] : [i, j]);
    planes = [[1, 2], pl(0, 2), pl(0, 1)].map(([i, j]) => ({ uv: vec2(c[i].div(s), c[j].div(s)), ax: [i, j] }));
  }
  const ws = [w.x, w.y, w.z];
  let col = vec3(0), orm = vec3(0), dn = vec3(0);
  planes.forEach((P, k) => {
    if (set.map) col = col.add(texture(set.map, P.uv).rgb.mul(ws[k]));
    if (set.orm) orm = orm.add(texture(set.orm, P.uv).rgb.mul(ws[k]));
    if (set.normalMap && (L.normal ?? 1) > 0) {
      const t = texture(set.normalMap, P.uv).xyz.mul(2).sub(1), sg = sign(sign([nf.x, nf.y, nf.z][k]).add(0.5));
      dn = dn.add(e[P.ax[0]].mul(t.x.mul(sg)).add(e[P.ax[1]].mul(t.y)).mul(ws[k]));
    }
  });
  // (its colour: the photograph's light and shade in the tint, and as much of its own colour as chroma says; contrast:
  // how much of its departures from its mean colour stay, 1 as photographed, less for a face more even than the photograph)
  const mean = L.mean ?? [0.5, 0.5, 0.5], tint = L.tint ?? mean, lm = LUM[0] * mean[0] + LUM[1] * mean[1] + LUM[2] * mean[2];
  if ((L.contrast ?? 1) !== 1) col = mix(v3(mean), col, float(L.contrast));
  const shadeOnly = v3(tint).mul(dot(col, v3(LUM)).div(lm)), own = col.mul(v3(tint.map((x, i) => x / Math.max(mean[i], 1e-4))));
  const color = set.map ? mix(shadeOnly, own, float(L.chroma ?? 1)) : null;
  return { color, rough: set.orm ? orm.y : null, ao: set.orm ? orm.x : null, normal: set.normalMap ? normalize(n.add(dn.mul(L.normal ?? 1))) : null };
}
// each vertex's normal from the outer skin's triangles alone (their mean crack under a half; area-weighted), its own
// normal where it has none: what the skin beside a crack looks like before the crack is there
function skinNormals(position, normal, index, crack) {
  const out = new Float32Array(position.length);
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t], b = index[t + 1], c = index[t + 2];
    if ((crack[a] + crack[b] + crack[c]) / 3 >= 0.5) continue;
    const e1 = [0, 1, 2].map(k => position[b * 3 + k] - position[a * 3 + k]), e2 = [0, 1, 2].map(k => position[c * 3 + k] - position[a * 3 + k]);
    const fn = jcross(e1, e2);
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) out[v * 3 + k] += fn[k];
  }
  for (let v = 0; v < out.length / 3; v++) {
    const l = Math.hypot(out[v * 3], out[v * 3 + 1], out[v * 3 + 2]);
    for (let k = 0; k < 3; k++) out[v * 3 + k] = l > 0 ? out[v * 3 + k] / l : normal[v * 3 + k];
  }
  return out;
}

// a texture's mean colour (sRGB, 0..1 as an image reports it) as linear
export const linearMean = c => c.map(lin);

// the inside and outside of each material, from the rest position X (vec3), the face's rest normal n, crack (0..1); with
// o.maps, photographed sets laid on (see fragmentMaterial)
const jcross = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
const jnorm = p => { const l = Math.hypot(...p) || 1; return p.map(x => x / l); };
const bent = (n, nm, w) => (nm ? normalize(mix(n, nm, w)) : null);
function shade(look, X, n, crack, o) {
  const k = look.kind, outerC = look.outer ?? look.light ?? [0.6, 0.6, 0.6], inner = v3(look.inner ?? outerC), outer = v3(outerC);
  const cr = smoothstep(0.2, 0.6, crack), M = o.maps ?? {}, photo = !!o.maps;
  if (k === 'wood') {
    const aJ = jnorm(o.grainAxis ?? [1, 0, 0]), upJ = Math.abs(aJ[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0], bJ = jnorm(jcross(aJ, upJ)), cJ = jcross(bJ, aJ);
    const a = v3(aJ), b = v3(bJ), c = v3(cJ);
    // a frame round the grain: along, and two across (the pith of the log at o.pith, or the board's middle)
    const along = dot(X, a), across = dot(X, b), depth = dot(X, c);
    const ring = look.ring ?? 0.003;
    const wg = woodGrain({ along, across, depth: depth.add(0.08), seed: float(o.seed ?? 0.37), ring, light: look.light, dark: look.dark, knots: 0, fibre: 0.8 });
    // end grain (the face looks along the grain): its rings (drawn here: a photograph of a board has none); side grain:
    // the photograph's, its grain along the board's
    const endness = abs(dot(n, a)), endW = smoothstep(0.6, 0.9, endness);
    const side = M.outer?.set ? laid({ ...M.outer, frame: [aJ, bJ, cJ] }, X, n) : null;
    const sideC = side?.color ?? wg.color, sideR = side?.rough ?? wg.rough;
    // (a pattern finer than a pixel fades to its average: only where the shader can tell, in a fragment shader)
    const seen = (u, w) => (o.aa ? float(1).sub(smoothstep(w * 0.5, w * 1.5, fwidth(u))) : float(1));
    // end grain as a cut across the fibres shows it: darker than the side grain (the cut fibres' open ends take light in:
    // chosen, 0.78 of the rings' colour, from photographs of sawn oak and pine ends), the rings, and where the wood is
    // ring-porous (look.pores: oak, a band of vessels about 0.25 mm across at the start of each year) its pores; its rays
    // (look.rays, their spacing round the ring: oak's broad rays, pale lines out from the pith across the rings, a few
    // centimetres long). Sizes from the Wood Handbook (FPL-GTR-282, 2021, ch. 2: white oak's large pores and rays); the
    // shares and shades chosen
    const rr = length(vec2(wg.rx, wg.ry)), tang = atan(wg.ry, wg.rx).mul(rr);
    let endC = wg.color.mul(0.78), endH = float(0);
    if (look.pores) {
      const ps = look.pores, early = float(1).sub(smoothstep(0.1, 0.28, wg.phase));
      const pw = mx_worley_noise_float(vec3(tang.div(ps * 2.2), rr.div(ps * 2.2), along.div(ps * 30)));
      const pore = smoothstep(0.42, 0.28, pw).mul(early), vis = seen(tang, ps);
      // (seen from too far for each pore, the earlywood band darker by their share of it)
      endC = endC.mul(mix(float(1).sub(early.mul(0.2)), float(1).sub(pore.mul(0.65)), vis));
      endH = endH.sub(pore.mul(vis).mul(0.00012));
    }
    if (look.rays) {
      const sp = look.rays, u = tang.div(sp), cell = floor(u), off = hash(cell.add(17.3)).mul(0.6).add(0.2);
      const dist = abs(fract(u).sub(off)).mul(sp), half = mix(0.0001, 0.0003, hash(cell.add(3.3)));
      // (each ray runs out a few centimetres and stops, the next one starting elsewhere)
      const on = smoothstep(0.3, 0.4, hash(cell.mul(7.1).add(floor(rr.div(0.014).add(hash(cell.add(9.1)))).mul(13.7))));
      const ray = smoothstep(half, half.mul(0.4), dist).mul(on).mul(seen(tang, 0.0004));
      endC = mix(endC, wg.color.mul(1.12), ray.mul(0.75));
      endH = endH.add(ray.mul(0.00004));
    }
    // (the end's cut face: fine fibre ends, a faint texture all over)
    endC = endC.mul(mx_noise_float(X.mul(2500)).mul(0.08).add(0.92));
    const outerCol = mix(sideC, endC, endW), outerR = mix(sideR, float(0.85), endW);
    // fresh wood inside: lighter, warmer, in the face's own colour; side grain torn: fibre bundles pulled apart along the
    // grain, standing in ridges about a millimetre across with finer fibres on them (relief, and darker in the grooves
    // between: sizes chosen from photographs of split oak and pine); end grain where a split crosses the fibres: as above
    const fresh = sideC.mul(1.3).add(vec3(0.04, 0.025, 0.0));
    const fH = mx_noise_float(vec3(along.mul(14), across.mul(1300), depth.mul(1300))).mul(0.5).add(0.5);
    const fF = mx_noise_float(vec3(along.mul(45), across.mul(4200), depth.mul(4200)).add(5.1)).mul(0.5).add(0.5).sub(0.5).mul(seen(across, 0.00025)).add(0.5);
    const torn = fresh.mul(mix(0.62, 1.15, fH.mul(0.7).add(fF.mul(0.3))));
    const insideC = mix(torn, endC, endW);
    const bump = mix(fH.mul(0.0004).add(fF.mul(0.00012)).mul(cr), endH, endW);
    return { color: mix(outerCol, insideC, cr), rough: mix(outerR, float(0.93), cr), metal: float(0), ao: side?.ao ? mix(side.ao, float(1), max(cr, endW)) : null, normal: bent(n, side?.normal, float(1).sub(cr).mul(float(1).sub(endW))), bump };
  }
  if (k === 'concrete' || k === 'stone') {
    const agg = v3(look.aggregate ?? [0.4, 0.4, 0.4]);
    // aggregate: Worley cells about 10 mm, stones where the cell's own value says so
    const w = mx_worley_noise_float(X.mul(90));
    const stone = smoothstep(0.42, 0.30, w).mul(cr);
    const tint = mx_noise_float(X.mul(31)).mul(0.08);
    const speck = mx_noise_float(X.mul(1400)).mul(0.06);
    if (k === 'stone') {
      const g1 = mx_noise_float(X.mul(260)), g2 = mx_noise_float(X.mul(330).add(7));
      const feld = smoothstep(0.25, 0.45, g1), mica = smoothstep(0.55, 0.7, g2);
      const base = mix(mix(outer, v3([0.74, 0.62, 0.58]), feld.mul(0.6)), agg, mica);
      return { color: mix(base, base.mul(1.08), cr).add(speck), rough: mix(float(0.55), float(0.85), cr), metal: float(0) };
    }
    // (photographed: the cast face's pores and the aggregate a break shows)
    const O = M.outer?.set ? laid(M.outer, X, n) : null, I = M.inner?.set ? laid(M.inner, X, n) : null;
    const paste = mix(O?.color ?? outer.add(tint).add(speck), I?.color ?? inner.add(tint).add(speck), cr);
    const solid = I ? paste : mix(paste, agg.add(mx_noise_float(X.mul(200)).mul(0.07)), stone);
    // air voids a break opens: round pits 1-2 mm and 0.5-1 mm across (entrapped air, 1-3 % of a mix's volume: ACI 212.3R;
    // their sizes and share chosen from photographs of broken pavers), dark inside, sunk in the relief
    const some = smoothstep(0.35, 0.6, mx_noise_float(X.mul(45)).mul(0.5).add(0.5));
    // (Worley cells 7 and 3.3 mm, a void within 0.2 of a cell of its point: on a cut through them, about 2 % of the face)
    const breakVoids = max(smoothstep(0.2, 0.16, mx_worley_noise_float(X.mul(140))).mul(some), smoothstep(0.2, 0.16, mx_worley_noise_float(X.mul(300).add(4.7))).mul(float(1).sub(some).mul(0.6).add(0.4))).mul(cr);
    // bugholes: the air trapped against the mould, open on the cast face as pits 1-3 mm across (ACI 347.3R grades formed
    // faces by them; chosen: a quarter of a per cent of the face dark, gathered in a few patches where the air rose
    // against the mould, for a paver vibrated in it): two layers of Worley cells 6.7 mm, a pit within 0.19-0.23 of a cell of a point where
    // a slow noise (features about 10 cm) lets them gather; shallow, a third of a millimetre, its wall lit and only its
    // bottom (within 0.13-0.17 of a cell) dark
    const gather = smoothstep(0.49, 0.65, mx_noise_float(X.mul(9).add(1.3)).mul(0.5).add(0.5)).mul(float(1).sub(cr));
    const wb = min(mx_worley_noise_float(X.mul(150).add(2.9)), mx_worley_noise_float(X.mul(150).add(17.3)));
    const bugholes = smoothstep(0.23, 0.19, wb).mul(gather), bugBottom = smoothstep(0.17, 0.13, wb).mul(gather);
    const voids = max(breakVoids, bugBottom);
    const color = mix(solid, solid.mul(0.28), voids);
    const rough = max(mix(O?.rough ?? float(0.88), I?.rough ?? float(0.97), cr).sub(I ? float(0) : stone.mul(0.25)), voids);
    const nrm = O?.normal || I?.normal ? normalize(mix(O?.normal ?? n, I?.normal ?? n, cr)) : null;
    return { color, rough, metal: float(0), ao: O?.ao || I?.ao ? mix(O?.ao ?? float(1), I?.ao ?? float(1), cr).mul(float(1).sub(voids.mul(0.6))) : float(1).sub(voids.mul(0.6)), normal: nrm, bump: breakVoids.mul(-0.0007).sub(bugholes.mul(0.0003)), voids };
  }
  if (k === 'ceramic') {
    // a white glaze (its sheen the clear coat's) over the body: photographed where it broke, in the body's colour (hard
    // porcelain's body is white and vitrified: its break fine-grained, with a little sheen)
    const grit = mx_noise_float(X.mul(1800)).mul(0.04);
    const I = M.inner?.set ? laid({ tint: look.inner, chroma: 0, ...M.inner }, X, n) : null;
    const glaze = photo ? outer.add(mx_noise_float(X.mul(40)).mul(0.012)) : outer;
    // the glaze's own thickness where a break crosses it (o.depth: how far below the skin a point lies, m): a band
    // look.glazeDepth deep along the break's edges, glassy and a little grey-green where the light goes into it rather
    // than back from the white body under it (the shade chosen, from photographs of broken porcelain)
    const G = look.glazeDepth ?? 0.0003, band = o.depth ? smoothstep(G * 1.15, G * 0.85, o.depth).mul(cr) : float(0);
    const body = I?.color ?? inner.add(grit), edge = outer.mul(vec3(0.8, 0.86, 0.85));
    const color = mix(mix(glaze, body, cr), edge, band);
    const rough = mix(mix(float(0.12), I?.rough ?? float(0.6), cr), float(0.08), band);
    return { color, rough, metal: float(0), coat: float(1).sub(cr).add(band), normal: bent(n, I?.normal, cr.mul(float(1).sub(band))), ao: I?.ao ? mix(float(1), I.ao, cr.mul(float(1).sub(band))) : null, band };
  }
  if (k === 'ice') {
    // clear ice, its fracture faces frosted and whiter (light turned back by the crack's surface); with maps (the
    // photographed look, even with no sets for it) air in it too: bubbles (Worley cells about 1 mm, more of them in a
    // cloudy core) and frost on its skin in patches
    const frost = mx_noise_float(X.mul(600)).mul(0.5).add(0.5);
    // (o.crush: { at (the impact point, in the rest frame), radius (m), show (0..1: the blow has landed) }: the ice the
    // blow crushed, white and opaque with its microcracks, round where it struck: on the faces that break opened at once,
    // on its skin from the blow on; its edge ragged)
    const crushed = o.crush ? smoothstep(o.crush.radius, o.crush.radius * 0.35, length(X.sub(v3(o.crush.at))).add(mx_noise_float(X.mul(380)).mul(o.crush.radius * 0.3))).mul(max(cr, float(o.crush.show ?? 1))) : float(0);
    const white = vec3(0.93, 0.95, 0.97);
    if (!photo) return { color: mix(mix(outer, inner.mul(mix(0.95, 1.05, frost)), cr), white, crushed), rough: max(mix(float(0.04), float(0.35), cr.mul(frost)), crushed.mul(0.7)), metal: float(0), clear: max(float(1).sub(cr.mul(0.6)).sub(crushed), 0), crushed };
    const cloud = smoothstep(0.1, 0.6, mx_noise_float(X.mul(9)).mul(0.5).add(0.5));
    const bub = smoothstep(0.07, 0.02, mx_worley_noise_float(X.mul(900))).mul(cloud);
    const skin = smoothstep(0.62, 0.92, mx_noise_float(X.mul(70)).mul(0.5).add(0.5)).mul(mx_noise_float(X.mul(900)).mul(0.5).add(0.5)).mul(float(1).sub(cr));
    // (a break in clear ice is clear as well: a fresh fracture face is glassy, frosted only in patches where the crack's
    // surface is rough enough to turn light back (veil: from a tenth to nearly half of it, by the frost noise; chosen, from
    // photographs of broken ice blocks: clear faces with milky patches), and white along its edge, chipped and crushed as
    // it opened (edge: where the crack attribute runs between skin and break, about a triangle wide). A break drawn white
    // all over hid the clear body behind it, and every piece read as snow)
    const veil = cr.mul(mix(0.08, 0.45, frost.mul(frost))), edge = smoothstep(0.05, 0.35, crack).mul(smoothstep(0.95, 0.65, crack));
    // (seen through, clear ice scatters little: its own colour is a faint blue-grey; the light it gives back is its
    // reflections, and white where air, frost or a crack's edge turns it back: the white in proportion to what scatters)
    const color = mix(mix(mix(v3(outerC).mul(0.14), inner.mul(mix(0.95, 1.05, frost)), veil.div(veil.add(0.22))), vec3(0.95, 0.97, 1.0), max(max(bub.mul(0.8), skin.mul(0.5)), edge)), white, crushed);
    const rough = max(max(mix(float(0.04), float(0.35), cr.mul(frost)), skin.mul(0.3)), max(crushed, edge).mul(0.7));
    // (drawn see-through rather than by transmission, which a page's post-processing may not carry: clear where it is
    // clear, whiter and more solid where it is frosted, bubbled, at a break's edge or crushed; its reflections a clear
    // coat's)
    return { color, rough, metal: float(0), clear: max(float(1).sub(veil).sub(edge.mul(0.75)).sub(bub.mul(0.35)).sub(skin.mul(0.2)).sub(crushed), 0), opacity: min(max(max(max(bub.mul(0.9), skin.mul(0.6)), veil.add(edge.mul(0.75))).add(0.22), crushed.mul(0.97)), 1), coat: float(1).sub(cr).mul(float(1).sub(crushed)), crushed, edge };
  }
  // clay: the brick's face photographed, the wet clay inside it where it tore
  const O = M.outer?.set ? laid(M.outer, X, n) : null, I = M.inner?.set ? laid({ tint: look.inner, chroma: 0.3, ...M.inner }, X, n) : null;
  const n1 = mx_noise_float(X.mul(120)).mul(0.05);
  const nrm = O?.normal || I?.normal ? normalize(mix(O?.normal ?? n, I?.normal ?? n, cr)) : null;
  // the sand in a brick clay where it tore: grains about half a millimetre, paler than the wet clay round them and standing
  // out of it (a brick earth carries a quarter to a half of sand: chosen from photographs of torn green bricks)
  const sand = smoothstep(0.3, 0.18, mx_worley_noise_float(X.mul(1500))).mul(smoothstep(0.3, 0.55, mx_noise_float(X.mul(260)).mul(0.5).add(0.5))).mul(cr);
  const color = mix(mix(O?.color ?? outer.add(n1), I?.color ?? inner.add(n1), cr), v3(look.sand ?? [0.42, 0.33, 0.22]), sand.mul(0.7));
  return { color, rough: max(mix(O?.rough ?? float(0.75), I?.rough ? I.rough.mul(0.7) : float(0.55), cr), sand.mul(0.9)), metal: float(0), normal: nrm, ao: O?.ao || I?.ao ? mix(O?.ao ?? float(1), I?.ao ?? float(1), cr) : null, bump: sand.mul(0.00015), sand };
}

// (a height field's relief on a view-space normal N, from the height's and the surface's screen-space derivatives: Mikkelsen
// 2010, Bump Mapping Unparametrized Surfaces on the GPU; h in metres; in a fragment shader)
const bumped = (N, h) => {
  const px = dFdx(positionView), py = dFdy(positionView), r1 = cross(py, N), r2 = cross(N, px), det = dot(px, r1);
  const g = r1.mul(dFdx(h)).add(r2.mul(dFdy(h))).mul(sign(det));
  return normalize(N.mul(abs(det)).sub(g));
};

// the look of a fragment's surface at a rest position X with rest normal n and crack (0..1) as TSL nodes, without a
// material: { color, rough, metal, bump (m, the relief the material adds), ... }; o as fragmentMaterial's (aa: patterns
// finer than a pixel fade, only in a fragment shader). For tests and tools that sample the look in a compute pass.
export function fragmentLook(look, X, n, crack, o = {}) { return shade(look, X, n, crack, o); }

export function fragmentMaterial(THREE, look, o = {}) {
  const ice = look.kind === 'ice';
  const m = ice ? new THREE.MeshPhysicalNodeMaterial() : (look.kind === 'ceramic' ? new THREE.MeshPhysicalNodeMaterial() : new THREE.MeshStandardNodeMaterial());
  const X = attribute('restPos', 'vec3'), crack0 = attribute('crack', 'float');
  // (o.front: each place's crack only once the crack has reached it, and the skin's own normal there until then)
  const arrive = o.front ? attribute('arrive', 'float') : null, reached = o.front ? step(arrive, o.front.time) : null;
  const crack = reached ? crack0.mul(reached) : crack0;
  const n0 = reached ? normalize(mix(attribute('skinNormal', 'vec3'), normalLocal, reached)) : normalLocal;
  // (o.depth: true where the geometry carries skinDepth, fragmentGeometry's mesh.depth)
  const s = shade(look, o.origin ? X.add(v3(o.origin)) : X, n0, crack, { aa: true, ...o, crush: o.crush && reached ? { ...o.crush, show: reached } : o.crush, depth: o.depth ? attribute('skinDepth', 'float') : null });
  // (in ice, a fracture face inside the solid that the crack has not reached is not there yet: not drawn, or it would show
  // through the clear ice. Only in ice, and only one wholly inside: in an opaque piece such a face is hidden by the piece
  // round it, except where the bake's eroded material has gone from the rest shape (a crater, the crushed rim), and not
  // drawn it left a hole through the piece there before the crater had formed; and a face where a crack comes out on the
  // skin, crack under 1, is the surface until the crack comes)
  const gone = o.front?.gone ? attribute('gone', 'float') : null;
  m.colorNode = reached && (ice || gone) ? Fn(() => {
    if (ice) If(crack0.greaterThan(0.999).and(arrive.greaterThan(o.front.time)), () => { Discard(); });
    if (gone) If(gone.lessThanEqual(o.front.time), () => { Discard(); });
    return s.color;
  })() : s.color;
  m.roughnessNode = s.rough;
  m.metalnessNode = s.metal;
  if (s.ao) m.aoNode = s.ao;
  // (the surface's normal: the rest normal, bent by a photographed set's normal map when there is one)
  const nRest = s.normal ?? n0;
  // (the look's own relief, s.bump, on whatever normal the surface ends with)
  const relief = nv => (s.bump ? bumped(nv, s.bump) : nv);
  // (what a normal map adds to the rest normal, on a normal the piece has been bent to)
  const mapped = n => (s.normal ? normalize(n.add(nRest.sub(n0))) : n);
  // (ice seen through is drawn on both sides: a far face's normal is turned to the eye, as three does on its own)
  if ((s.normal || s.bump || reached) && !o.pose && !o.skin) m.normalNode = relief(ice && s.opacity ? transformNormalToView(nRest).mul(faceDirection) : transformNormalToView(nRest));
  if (look.kind === 'ceramic') { m.clearcoatNode = s.coat; m.clearcoatRoughnessNode = float(0.05); }
  if (ice && s.opacity) {
    // (both sides drawn, the far ones first (three draws a see-through double-sided mesh back faces then front): the far
    // breaks of a piece show through its clear body; and as solid as the light it reflects at a slant (Schlick's
    // approximation of Fresnel's reflectance, F0 = ((n - 1) / (n + 1))^2 = 0.018 for ice, n = 1.31), so its edges seen
    // edge-on read as bright as glass's. The light turned back inside it past the critical angle (49.8 degrees) is not
    // drawn: that would need the reflection added on its own, not an opaque face)
    m.transparent = true; m.side = THREE.DoubleSide; m.ior = 1.31; m.clearcoatNode = s.coat; m.clearcoatRoughnessNode = float(0.03);
    const F0 = ((1.31 - 1) / (1.31 + 1)) ** 2, c = float(1).sub(abs(dot(normalView, positionViewDirection))).clamp(0, 1);
    m.opacityNode = max(s.opacity, float(F0).add(float(1 - F0).mul(c.mul(c).mul(c).mul(c).mul(c))));
  } else if (ice) {
    m.transmissionNode = s.clear.mul(0.92); m.ior = 1.31; m.thickness = 0.05; m.attenuationColor = new THREE.Color(0.85, 0.93, 1.0); m.attenuationDistance = 0.4;
  }
  if (o.pose) {
    const { xf, residualScale, blend } = o.pose, pc = int(attribute('piece', 'float').add(0.5));
    const rot = (q, v) => { const u = q.xyz, t = cross(u, v).mul(2); return v.add(t.mul(q.w)).add(cross(u, t)); };
    const W = blend ? 4 : 2, T = xf.element(pc.mul(W)), Q = xf.element(pc.mul(W).add(1));
    const r = attribute('residual', 'vec3').mul(residualScale);
    const nb = o.pose.normals ? mapped(attribute('bentNormal', 'vec3')) : nRest;
    let x = T.xyz.add(rot(Q, positionLocal.add(r)).mul(T.w)), nr = rot(Q, nb);
    if (blend) {
      const T1 = xf.element(pc.mul(4).add(2)), Q1 = xf.element(pc.mul(4).add(3)), r1 = attribute('residual1', 'vec3').mul(blend.residualScale1);
      x = mix(x, T1.xyz.add(rot(Q1, positionLocal.add(r1)).mul(T1.w)), blend.mix);
      nr = normalize(mix(nr, rot(Q1, nb), blend.mix));
    }
    m.positionNode = x;
    // (the clear coat's normal turned too: left at the rest normal, a piece turned away darkened under its own glaze)
    const nv = ice && s.opacity ? transformNormalToView(nr).mul(faceDirection) : transformNormalToView(nr);
    m.normalNode = relief(nv); if (m.isMeshPhysicalNodeMaterial) m.clearcoatNormalNode = nv;
  }
  if (o.skin) {
    const { S, rest, row = 10 } = o.skin;
    const sk = attribute('skin', 'vec4'), wt = attribute('weight', 'vec4');
    const P = Fn(() => {
      const acc = vec3(0).toVar();
      const one = (idx, w) => {
        const i = int(idx), b = i.mul(row);
        const xp = S.element(b).xyz, Xp = rest.element(i).xyz;
        const h0 = S.element(b.add(5)).xyz, h1 = S.element(b.add(6)).xyz, h2 = S.element(b.add(7)).xyz;
        const d = X.sub(Xp);
        const Fd = d.add(h0.mul(d.x)).add(h1.mul(d.y)).add(h2.mul(d.z));
        acc.addAssign(xp.add(Fd).mul(w));
      };
      one(sk.x, wt.x); one(sk.y, wt.y); one(sk.z, wt.z); one(sk.w, wt.w);
      return vec4(acc, 1);
    });
    m.positionNode = P().xyz;
    // the normal: cof(F) n = (F1 x F2, F2 x F0, F0 x F1) . n (columns F0 F1 F2 of F), at the vertices: a triangle's corners
    // may follow different particles, and a particle's number between two of them is another particle
    const N = varying(Fn(() => {
      const nn = vec3(0).toVar();
      const one = (idx, w) => {
        const b = int(idx).mul(row);
        const F0 = S.element(b.add(5)).xyz.add(vec3(1, 0, 0)), F1 = S.element(b.add(6)).xyz.add(vec3(0, 1, 0)), F2 = S.element(b.add(7)).xyz.add(vec3(0, 0, 1));
        nn.addAssign(cross(F1, F2).mul(n0.x).add(cross(F2, F0).mul(n0.y)).add(cross(F0, F1).mul(n0.z)).mul(w));
      };
      one(sk.x, wt.x); one(sk.y, wt.y); one(sk.z, wt.z); one(sk.w, wt.w);
      return normalize(nn);
    })());
    const nv = ice && s.opacity ? transformNormalToView(mapped(normalize(N))).mul(faceDirection) : transformNormalToView(mapped(normalize(N)));
    m.normalNode = relief(nv); if (m.isMeshPhysicalNodeMaterial) m.clearcoatNormalNode = nv;
  }
  return m;
}

// dust and grit as small points: { geometry (positions), material } from a list of positions and the material's look
export function dustMaterial(THREE, look, size = 0.002) {
  const m = new THREE.PointsNodeMaterial({ size, sizeAttenuation: true, transparent: false });
  const inner = look.inner ?? look.outer ?? look.light ?? [0.6, 0.6, 0.6];
  m.colorNode = vec3(...inner).mul(mx_noise_float(positionLocal.mul(4000)).mul(0.1).add(0.9));
  return m;
}
