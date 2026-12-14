// impostor: an object baked from many directions into octahedral impostor atlases, headless on the GPU, with the same bake a
// page runs (daedala/nodes/impostor's bakeImpostors), so a scene can make them ahead of time and a page load them, or a
// test check them. The result is an atlas field: every frame's albedo, coverage, normal (in the object's frame), depth,
// roughness and translucency; writeImpostor (from 'daedala') writes the three PNGs and the manifest a page loads with
// loadImpostorAtlas, and atlasFromBake turns the result into textures directly.
import { Geometry, Field, triangulate } from '../geo/geometry.js';
import { trapGpuErrors } from '../host/gpu.js';
import { nodeMemory, plannedFits } from '../geo/limits.js';
import * as SH from './shapes.js';

const fromSrgb = x => (x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4));

const impostor = {
  name: 'impostor', version: 1, category: 'export',
  summary: "Bake an object into octahedral impostor atlases (Brucks' octahedral impostors): N x N orthographic views of its bounding sphere from directions on a hemi-octahedral grid (things on the ground) or the whole octahedron, each frame's albedo with coverage, normal in the object's frame, depth toward the viewer, roughness and translucency (leaves, needles). On the GPU, headless, with the same bake pages run. Pages draw it with daedala/nodes/impostor: camera-facing quads blending the nearest views, marched through their depth so silhouettes hold, lit by the scene through the baked normals, handed off to the mesh by a dither.",
  inputs: { min: 1, max: 2, doc: "Polygons (closed prims): the object, with Cd (albedo, linear), N, roughness and translucency attributes if it has them (point or prim). Optional second input: an atlas field (from bake) its polygons sample through their uv, for cards of leaves or needles (see map)." },
  settings: {
    frames: { type: 'int', default: 12, min: 2, max: 32, doc: 'Views along each side of the grid (frames x frames in all). 8 for far things, 12 to 16 for things handed off near.' },
    size: { type: 'int', default: 128, min: 16, max: 1024, doc: 'Texels along each side of a frame. The atlas is frames x size square.' },
    hemi: { type: 'bool', default: true, doc: 'Views from the upper hemisphere only (trees, buildings, rocks on the ground: never seen from below), twice as dense. false: from every side (things in the air or under water).' },
    center: { type: 'numbers', default: [], doc: 'The bounding sphere\'s centre [x, y, z] (empty: the middle of the bounding box). Pages place an impostor by its object\'s origin; the centre is kept in the manifest.' },
    radius: { type: 'number', default: 0, min: 0, doc: 'The bounding sphere\'s radius in metres (0: the farthest point from the centre, plus a little).' },
    across: { type: 'enum', values: ['sphere', 'tall'], default: 'sphere', doc: "How wide each frame is: 'sphere' (square frames, the sphere's diameter both ways) or 'tall' (trees, towers, poles: a frame's right is always level, so it need only span the object's horizontal reach; frames stay the sphere's height and come out size wide and up to four times as tall, the same texel size both ways)." },
    albedo: { type: 'vec3', default: [0.5, 0.5, 0.5], min: 0, max: 1, doc: 'Albedo (linear) where the input has no colour attribute.' },
    color: { type: 'string', default: 'Cd', doc: 'The colour attribute (3 values, linear).' },
    roughness: { type: 'number', default: 0.85, min: 0, max: 1, doc: 'Roughness where the input has no roughness attribute.' },
    translucency: { type: 'number', default: 0, min: 0, max: 1, doc: 'How much light the surfaces let through (1 for leaves and needles) where the input has no translucency attribute.' },
    twoSided: { type: 'bool', default: false, doc: 'Draw both sides of every polygon (cards, leaves, open shells), each facing the view with its normal turned to it.' },
    map: { type: 'object', check: SH.shaped(SH.obj({ uv: SH.str(128), color: SH.either(SH.str(128), SH.listOf(SH.str(128), 3, 1)), alpha: SH.str(128), cutoff: SH.num(0, 1), field: SH.str(128) })), default: {}, doc: "With an atlas as the second input: { uv: 'uv' (a 2-value point or vertex attribute), color: ['Cd_r', 'Cd_g', 'Cd_b'] or one layer (grey) multiplying the albedo, alpha: 'alpha' (the layer cut out by cutoff), cutoff: 0.5, field: its name }. uv (0, 0) is the atlas's bottom-left (bake's rows run up)." },
    name: { type: 'string', default: 'impostor', doc: 'Name of the atlas field.' },
  },
  reads: ['P', 'N?', 'Cd?', 'roughness?', 'translucency?', 'uv? (map)'],
  writes: ["fields: <name> (kind 'atlas', frames * size wide, frames * height tall; layers alpha, Cd_r, Cd_g, Cd_b, normal_x, normal_y, normal_z (object frame), depth (toward the viewer, in radii, -1..1), roughness, translucency; rows from the bottom up)", 'detail.impostor: { field, frames, size, height (a frame\'s texels up), hemi, center, radius, extent ([across, up] half sizes, m), W, H, triangles, coverage (share of texels covered) }'],
  example: "g.impostor('cedar_imp', cedar, { frames: 12, size: 128, translucency: 1, twoSided: true })  // then writeImpostor(result, 'web/public/imp/cedar')",
  pitfalls: [
    "Frame (a, b) is column a and row b of the grid counted from the TOP of the image (as a page's texture rows run): writeImage-style rows run up, so the field's top row is frame row 0.",
    "The bounding sphere sets the texel size: a radius much larger than the object wastes texels. A tall tree's sphere is set by its height; give it frames of 192 or 256 if it is seen near.",
    "Bake things at rest: wind, fire and other animation are not baked (an impostor is still).",
    "Colours are linear (as Cd elsewhere); the colour PNG writeImpostor makes is sRGB and the page's texture decodes it.",
    "Thin things (needles, twigs) thin out at a frame's resolution: bake the cards a page draws far off (larger, clumped), not the finest level.",
    "Impostors are for things seen from a distance: within about five radii their flatness shows.",
  ],
  async cook(ctx, inputs, s) {
    const [src, atlasIn] = inputs;
    const { tri, prim } = triangulate(src), nt = prim.length;
    if (!nt) ctx.fail('empty_input', 'The impostor op bakes polygons: the input has none.', { hint: 'Give it a mesh (closed prims). Curves need sweep first; points need copytopoints.' });
    const P = src.P, attr = name => (src.points.has(name) ? { at: 'point', a: src.points.get(name) } : src.prims.has(name) ? { at: 'prim', a: src.prims.get(name) } : null);
    // the bounding sphere
    let center = s.center;
    if (center.length && center.length !== 3) ctx.fail('setting_type', `center must be [x, y, z] or empty, got ${JSON.stringify(center)}.`);
    const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'impostor');
    const used = mem.alloc(Uint8Array, src.pointCount, 'the points used'); for (let k = 0; k < tri.length; k++) used[src.vertPoint[tri[k]]] = 1;
    if (!center.length) {
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < src.pointCount; i++) if (used[i]) for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], P[i * 3 + c]); hi[c] = Math.max(hi[c], P[i * 3 + c]); }
      center = lo.map((l, c) => (l + hi[c]) / 2);
    }
    let radius = s.radius;
    if (!radius) { for (let i = 0; i < src.pointCount; i++) if (used[i]) radius = Math.max(radius, Math.hypot(P[i * 3] - center[0], P[i * 3 + 1] - center[1], P[i * 3 + 2] - center[2])); radius *= 1.01; }
    if (!(radius > 0)) ctx.fail('degenerate_input', 'The object has no size (all its points in one place).');
    // tall frames: across, the farthest any point is from the vertical through the centre; up, the radius
    let extent = [radius, radius], Fh = s.size;
    if (s.across === 'tall') {
      let reach = 0; for (let i = 0; i < src.pointCount; i++) if (used[i]) reach = Math.max(reach, Math.hypot(P[i * 3] - center[0], P[i * 3 + 2] - center[2]));
      reach = Math.max(reach * 1.01, radius / 4);
      extent = [reach, radius]; Fh = Math.min(4 * s.size, Math.max(s.size, Math.round((s.size * radius) / reach / 4) * 4));
    }
    // (the atlas it makes, ten layers of frames x size by frames x height texels, held to the node's limits before the GPU
    // is asked for it)
    plannedFits(ctx.limits, { values: s.frames * s.size * s.frames * Fh * 10 }, `impostor (${s.frames * s.size} x ${s.frames * Fh} texels, 10 layers)`);
    // map: the second input's atlas
    let map = null;
    if (Object.keys(s.map).length || atlasIn) {
      if (!atlasIn) ctx.fail('missing_input', 'map is set but there is no second input (an atlas field from bake).');
      const m = { uv: 'uv', color: null, alpha: 'alpha', cutoff: 0.5, field: '', ...s.map };
      const fields = [...atlasIn.fields].filter(([k, f]) => f.kind === 'atlas' && (!m.field || k === m.field));
      if (!fields.length) ctx.fail('missing_field', `The second input has no atlas field${m.field ? ` '${m.field}'` : ''}.`, { hint: `Fields: ${[...atlasIn.fields.keys()].join(', ') || 'none'}.` });
      const f = fields[0][1];
      const uvA = src.verts.has(m.uv) ? { at: 'vert', a: src.verts.get(m.uv) } : attr(m.uv);
      if (!uvA || uvA.a.size !== 2) ctx.fail('missing_attribute', `map needs a 2-value uv attribute '${m.uv}' on the polygons.`);
      for (const l of [m.alpha, ...(Array.isArray(m.color) ? m.color : m.color ? [m.color] : [])]) if (l && !f.layers.has(l)) ctx.fail('missing_layer', `The atlas has no layer '${l}'.`, { hint: `Layers: ${[...f.layers.keys()].join(', ')}.` });
      map = { ...m, f, uvA };
    }
    // unshared vertices (prim attributes and uvs per corner), as three draws them, and their copies on the GPU (with the
    // normals three.js works out for a mesh with none); the map's texture, its texels here and on the GPU: on the node's
    // account before the GPU is asked for
    const n = tri.length, pos = mem.alloc(Float32Array, n * 3, "the corners' places"), nor = mem.alloc(Float32Array, n * 3, "the corners' normals"), col = mem.alloc(Float32Array, n * 3, "the corners' colours"), ext = mem.alloc(Float32Array, n * 2, "the corners' roughness and translucency"), uvs = map ? mem.alloc(Float32Array, n * 2, "the corners' uvs") : null;
    mem.reserve(n * (map ? 13 : 11) + (src.points.has('N') ? 0 : 6 * n), 'the corners on the GPU');
    if (map) mem.reserve(2 * 4 * map.f.count, "the map's texture (its texels, and on the GPU)");
    const gpu = await ctx.gpu(), { THREE, renderer } = gpu;
    const tsl = await import('three/tsl');
    const imp = await import('../nodes/impostor.js');
    const N = src.points.has('N') ? src.points.data('N', { type: 'f32', size: 3 }) : null, Cd = attr(s.color), Ro = attr('roughness'), Tr = attr('translucency');
    if (Cd && Cd.a.size !== 3) ctx.fail('attribute_size', `color '${s.color}' needs 3 values; it has ${Cd.a.size}.`);
    const val = (A, k, p, t, size = 1, c = 0) => (A.at === 'point' ? A.a.data[p * size + c] : A.at === 'prim' ? A.a.data[prim[t] * size + c] : A.a.data[tri[k] * size + c]);
    for (let k = 0; k < n; k++) {
      const p = src.vertPoint[tri[k]], t = Math.floor(k / 3);
      pos.set(P.subarray(p * 3, p * 3 + 3), k * 3);
      if (N) nor.set(N.subarray(p * 3, p * 3 + 3), k * 3);
      for (let c = 0; c < 3; c++) col[k * 3 + c] = Cd ? val(Cd, k, p, t, 3, c) : s.albedo[c];
      ext[k * 2] = Ro ? val(Ro, k, p, t) : s.roughness; ext[k * 2 + 1] = Tr ? val(Tr, k, p, t) : s.translucency;
      if (uvs) for (let c = 0; c < 2; c++) uvs[k * 2 + c] = val(map.uvA, k, p, t, 2, c);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.BufferAttribute(col, 3)); geo.setAttribute('rt', new THREE.BufferAttribute(ext, 2));
    if (N) geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); else geo.computeVertexNormals();
    if (uvs) geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0, side: s.twoSided ? THREE.DoubleSide : THREE.FrontSide });
    let color = tsl.attribute('color', 'vec3'), mapTex = null;
    if (map) {
      // the atlas's layers as one RGBA float texture (rows run up, as the uv does)
      const f = map.f, [w, h] = f.dims, px = new Float32Array(w * h * 4), cl = Array.isArray(map.color) ? map.color : map.color ? [map.color, map.color, map.color] : null, al = map.alpha ? f.layers.get(map.alpha) : null;
      for (let i = 0; i < w * h; i++) { for (let c = 0; c < 3; c++) px[i * 4 + c] = cl ? f.layers.get(cl[c])[i] : 1; px[i * 4 + 3] = al ? al[i] : 1; }
      mapTex = new THREE.DataTexture(px, w, h, THREE.RGBAFormat, THREE.FloatType);
      Object.assign(mapTex, { flipY: false, magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter, needsUpdate: true });
      const t = tsl.texture(mapTex, tsl.uv());
      color = color.mul(t.rgb);
      mat.opacityNode = t.a; mat.alphaTest = map.cutoff;
    }
    mat.colorNode = color;
    mat.roughnessNode = tsl.attribute('rt', 'vec2').x;
    mat.mrtNode = imp.bakeExtra({ translucency: tsl.attribute('rt', 'vec2').y });
    const mesh = new THREE.Mesh(geo, mat); mesh.frustumCulled = false;
    let atlas, layers;
    await trapGpuErrors(gpu, 'the impostor bake', async () => {
      atlas = imp.bakeImpostors(renderer, [{ object: mesh, center, radius, extent }], { frames: s.frames, size: s.size, height: Fh, hemi: s.hemi });
      const rt = atlas.targets[0];
      layers = [];
      for (let i = 0; i < 3; i++) layers.push(await renderer.readRenderTargetPixelsAsync(rt, 0, 0, atlas.W, atlas.H, i));
      rt.dispose();
    });
    geo.dispose(); mat.dispose(); mapTex?.dispose();
    const { W, H } = atlas, field = new Field({ kind: 'atlas', dims: [W, H], origin: [0, 0, 0], dx: (2 * extent[0]) / s.size });
    const L = {}; for (const k of ['alpha', 'Cd_r', 'Cd_g', 'Cd_b', 'normal_x', 'normal_y', 'normal_z', 'depth', 'roughness', 'translucency']) L[k] = field.addLayer(k);
    const [C, Nn, E] = layers;
    let covered = 0;
    for (let r = 0; r < H; r++) {
      const y = H - 1 - r;   // texture rows run down, the field's up
      for (let x = 0; x < W; x++) {
        const o = (r * W + x) * 4, i = y * W + x, a = C[o + 3] / 255;
        if (!(a > 0)) continue;
        covered++;
        L.alpha[i] = a;
        L.Cd_r[i] = fromSrgb(C[o] / 255 / a); L.Cd_g[i] = fromSrgb(C[o + 1] / 255 / a); L.Cd_b[i] = fromSrgb(C[o + 2] / 255 / a);
        const nx = Nn[o] / 255 / a * 2 - 1, ny = Nn[o + 1] / 255 / a * 2 - 1, nz = Nn[o + 2] / 255 / a * 2 - 1, l = Math.hypot(nx, ny, nz) || 1;
        L.normal_x[i] = nx / l; L.normal_y[i] = ny / l; L.normal_z[i] = nz / l;
        L.depth[i] = E[o] / 255 / a * 2 - 1; L.roughness[i] = E[o + 1] / 255 / a; L.translucency[i] = E[o + 2] / 255 / a;
      }
    }
    const g = new Geometry();
    g.fields.set(s.name, field);
    g.detail.impostor = { field: s.name, frames: s.frames, size: s.size, height: Fh, hemi: s.hemi, center: center.map(v => +v.toPrecision(7)), radius: +radius.toPrecision(7), extent: extent.map(v => +v.toPrecision(7)), W, H, triangles: nt, coverage: +(covered / (W * H)).toFixed(4) };
    return g;
  },
};

export default [impostor];
