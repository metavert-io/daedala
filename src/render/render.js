// Pictures of geometry, headless: polygons as lit meshes, polylines as lines, loose points as small spheres, heightfields
// as surfaces. Cameras frame the bounding box automatically. `sheet` puts four views in one image.
// Colour: the Cd attribute if present, or false colour of any attribute (`color: 'v'`), with the range reported back; or a
// checker texture through the uv attribute (`checker: squares` across the unit square), to judge an unwrap. Normals: the
// vertex attribute N (per corner) where there is one, else the point attribute N, else flat.
import { getGpu } from '../host/gpu.js';
import { encodePNG } from '../host/png.js';
import { triangulate } from '../geo/geometry.js';
import { fail } from '../errors.js';

const VIEWS = ['persp', 'top', 'front', 'side'];

// viridis-like ramp, 0..1 -> rgb
const RAMP = [[0.267, 0.005, 0.329], [0.229, 0.322, 0.546], [0.128, 0.567, 0.551], [0.369, 0.789, 0.383], [0.993, 0.906, 0.144]];
function ramp(t) {
  t = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0)) * (RAMP.length - 1);
  const i = Math.min(RAMP.length - 2, Math.floor(t)), f = t - i;
  return RAMP[i].map((a, k) => a + (RAMP[i + 1][k] - a) * f);
}

// Per-point colours: Cd, or false colour of `color` (scalar, or the length of a vector). Returns { rgb, range } or null.
function pointColors(geo, color, frame) {
  const n = geo.pointCount;
  if (color) {
    const a = geo.points.get(color);
    if (a.type === 'str') fail('bad_color', `Cannot colour by the string attribute '${color}'.`);
    const val = new Float32Array(n);
    for (let i = 0; i < n; i++) { let s2 = 0; for (let c = 0; c < a.size; c++) { const x = a.data[i * a.size + c]; s2 += x * x; } val[i] = a.size === 1 ? a.data[i] : Math.sqrt(s2); }
    let lo = Infinity, hi = -Infinity;
    for (const x of val) { if (x < lo) lo = x; if (x > hi) hi = x; }
    const rgb = new Float32Array(n * 3), span = hi - lo || 1;
    for (let i = 0; i < n; i++) rgb.set(ramp((val[i] - lo) / span), i * 3);
    return { rgb, range: { attrib: color, min: lo, max: hi, of: a.size === 1 ? 'value' : 'length' } };
  }
  if (geo.points.has('Cd')) { const a = geo.points.get('Cd', { type: 'f32' }); if (a.size === 3) return { rgb: a.data, range: null }; }
  return null;
}

function positionsAt(geo, frame) {
  if (!geo.pointCount) return new Float32Array(0);   // a bare field has no points
  if (frame === undefined || frame === null || !geo.frames) return geo.P;
  const f = geo.frames, nf = f.times.length, k = frame < 0 ? nf + frame : frame;
  if (k < 0 || k >= nf) fail('bad_frame', `Frame ${frame} is out of range (0..${nf - 1}).`);
  const a = f.attribs.get('P'), n = geo.pointCount;
  return a.data.subarray(k * n * 3, (k + 1) * n * 3);
}

function bounds(P, geo) {
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i += 3) for (let c = 0; c < 3; c++) { const v = P[i + c]; if (v < mn[c]) mn[c] = v; if (v > mx[c]) mx[c] = v; }
  for (const f of geo.fields.values()) {
    if (f.kind === 'volume') { for (let c = 0; c < 3; c++) { mn[c] = Math.min(mn[c], f.origin[c]); mx[c] = Math.max(mx[c], f.origin[c] + f.dims[c] * f.dx); } continue; }
    if (f.kind !== 'height') continue;
    const h = f.layers.get('height'); if (!h) continue;
    const w = f.layers.get('water');
    let lo = Infinity, hi = -Infinity; for (let i = 0; i < h.length; i++) { const v = h[i]; if (v < lo) lo = v; if (v + (w ? w[i] : 0) > hi) hi = v + (w ? w[i] : 0); }
    mn[0] = Math.min(mn[0], f.origin[0]); mx[0] = Math.max(mx[0], f.origin[0] + f.dims[0] * f.dx);
    mn[2] = Math.min(mn[2], f.origin[2]); mx[2] = Math.max(mx[2], f.origin[2] + f.dims[1] * f.dx);
    mn[1] = Math.min(mn[1], lo); mx[1] = Math.max(mx[1], hi);
  }
  if (!Number.isFinite(mn[0])) return { mn: [-1, -1, -1], mx: [1, 1, 1] };
  return { mn, mx };
}

// uv for the checker: the vertex attribute where there is one, else the point attribute
function uvSource(geo) {
  if (geo.verts.has('uv')) return { perVertex: true, data: geo.verts.data('uv', { type: 'f32', size: 2 }) };
  if (geo.points.has('uv')) return { perVertex: false, data: geo.points.data('uv', { type: 'f32', size: 2 }) };
  fail('bad_checker', 'A checker render needs a uv attribute (point or vertex, f32x2).', { hint: "Unwrap the mesh first: g.uv('unwrapped', mesh)." });
}
// squares light and dark, tinted red along u and blue along v (so turns and mirrors show), with a thin line round each
function checkerTexture(THREE, squares) {
  const size = 1024, cell = size / squares, d = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = Math.floor(x / cell), j = Math.floor(y / cell), dark = (i + j) & 1, fx = (x % cell) / cell, fy = (y % cell) / cell;
    const edge = fx < 0.04 || fy < 0.04, u = x / size, v = y / size, o = (y * size + x) * 4;
    const k = edge ? 0.15 : dark ? 0.35 : 0.92;
    d[o] = Math.round(255 * k * (0.55 + 0.45 * u)); d[o + 1] = Math.round(255 * k * 0.8); d[o + 2] = Math.round(255 * k * (0.55 + 0.45 * v)); d[o + 3] = 255;
  }
  const t = new THREE.DataTexture(d, size, size, THREE.RGBAFormat);
  t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true;
  return t;
}

function buildScene(THREE, geo, { color, frame, checker }) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1d2128);
  scene.add(new THREE.HemisphereLight(0xe8eefc, 0x3a3328, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2); sun.position.set(0.6, 1, 0.45); scene.add(sun);
  const P = positionsAt(geo, frame), colors = pointColors(geo, color, frame);
  const base = new THREE.Color(0xc9a27a);
  const { tri } = triangulate(geo);
  const usedByPrim = new Uint8Array(geo.pointCount);
  for (let v = 0; v < geo.vertCount; v++) usedByPrim[geo.vertPoint[v]] = 1;
  if (tri.length) {
    // unshared vertices: flat-shaded unless the geometry carries N
    const vN = geo.verts.has('N') && geo.verts.get('N').type === 'f32' && geo.verts.get('N').size === 3 ? geo.verts.data('N') : null;
    const nT = tri.length, pos = new Float32Array(nT * 3), col = colors ? new Float32Array(nT * 3) : null, nor = vN || geo.points.has('N') ? new Float32Array(nT * 3) : null;
    const N = nor && !vN ? geo.points.data('N') : null;
    const uvAt = checker ? uvSource(geo) : null, uvs = uvAt ? new Float32Array(nT * 2) : null;
    for (let k = 0; k < nT; k++) {
      const p = geo.vertPoint[tri[k]];
      pos.set(P.subarray(p * 3, p * 3 + 3), k * 3);
      if (col) col.set(colors.rgb.subarray(p * 3, p * 3 + 3), k * 3);
      if (vN) nor.set(vN.subarray(tri[k] * 3, tri[k] * 3 + 3), k * 3); else if (nor) nor.set(N.subarray(p * 3, p * 3 + 3), k * 3);
      if (uvs) { const i = uvAt.perVertex ? tri[k] : p; uvs[k * 2] = uvAt.data[i * 2]; uvs[k * 2 + 1] = uvAt.data[i * 2 + 1]; }
    }
    const bg = new THREE.BufferGeometry();
    bg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    bg.computeVertexNormals();
    if (nor) {   // use N where it is a real direction; zero-length N (e.g. filled in by merge) falls back to the face normal
      const face = bg.getAttribute('normal').array;
      for (let k = 0; k < nT; k++) if (Math.hypot(nor[k * 3], nor[k * 3 + 1], nor[k * 3 + 2]) < 0.5) nor.set(face.subarray(k * 3, k * 3 + 3), k * 3);
      bg.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    }
    if (col) bg.setAttribute('color', new THREE.BufferAttribute(col, 3));
    if (uvs) bg.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    const m = new THREE.MeshStandardMaterial({ color: col || uvs ? 0xffffff : base, vertexColors: !!col, roughness: 0.75, metalness: 0, side: THREE.DoubleSide, flatShading: !nor, ...(uvs ? { map: checkerTexture(THREE, checker) } : {}) });
    scene.add(new THREE.Mesh(bg, m));
  }
  // polylines
  const seg = [];
  for (let p = 0; p < geo.primCount; p++) {
    if (geo.primClosed[p]) continue;
    for (let v = geo.primStart[p]; v + 1 < geo.primStart[p + 1]; v++) seg.push(geo.vertPoint[v], geo.vertPoint[v + 1]);
  }
  if (seg.length) {
    const pos = new Float32Array(seg.length * 3);
    seg.forEach((p, k) => pos.set(P.subarray(p * 3, p * 3 + 3), k * 3));
    const bg = new THREE.BufferGeometry(); bg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    scene.add(new THREE.LineSegments(bg, new THREE.LineBasicMaterial({ color: 0xffe0b0 })));
  }
  // loose points: instanced spheres sized to the cloud
  const loose = [];
  for (let i = 0; i < geo.pointCount; i++) if (!usedByPrim[i]) loose.push(i);
  if (loose.length) {
    const { mn, mx } = bounds(P, geo), diag = Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) || 1;
    const r = geo.points.has('pscale') ? null : Math.max(diag / Math.cbrt(loose.length) * 0.18, diag * 0.0015);
    const sp = new THREE.IcosahedronGeometry(1, loose.length > 200000 ? 0 : 1);
    const mesh = new THREE.InstancedMesh(sp, new THREE.MeshStandardMaterial({ color: colors ? 0xffffff : 0xd8b48a, roughness: 0.8 }), loose.length);
    const m4 = new THREE.Matrix4(), c = new THREE.Color(), ps = r ? null : geo.points.data('pscale');
    loose.forEach((i, k) => {
      const s = r ?? ps[i];
      m4.makeScale(s, s, s).setPosition(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
      mesh.setMatrixAt(k, m4);
      if (colors) mesh.setColorAt(k, c.setRGB(colors.rgb[i * 3], colors.rgb[i * 3 + 1], colors.rgb[i * 3 + 2]));
    });
    scene.add(mesh);
  }
  // heightfields
  for (const f of geo.fields.values()) {
    if (f.kind !== 'height' || !f.layers.has('height')) continue;
    const [nx, nz] = f.dims, h = f.layers.get('height'), step = Math.max(1, Math.ceil(Math.max(nx, nz) / 512));
    const mx = Math.ceil(nx / step), mz = Math.ceil(nz / step), pos = new Float32Array(mx * mz * 3), idx = [];
    for (let z = 0; z < mz; z++) for (let x = 0; x < mx; x++) {
      const ix = Math.min(nx - 1, x * step), iz = Math.min(nz - 1, z * step), k = (z * mx + x) * 3;
      pos[k] = f.origin[0] + (ix + 0.5) * f.dx; pos[k + 1] = h[iz * nx + ix]; pos[k + 2] = f.origin[2] + (iz + 0.5) * f.dx;
    }
    for (let z = 0; z + 1 < mz; z++) for (let x = 0; x + 1 < mx; x++) { const a = z * mx + x; idx.push(a, a + mx, a + 1, a + 1, a + mx, a + mx + 1); }
    const bg = new THREE.BufferGeometry(); bg.setAttribute('position', new THREE.BufferAttribute(pos, 3)); bg.setIndex(idx); bg.computeVertexNormals();
    scene.add(new THREE.Mesh(bg, new THREE.MeshStandardMaterial({ color: 0x8f9a6e, roughness: 0.9 })));
    // water on it: the surface (height + water) wherever a triangle has a wet corner
    const w = f.layers.get('water');
    if (w) {
      const wp = pos.slice(), wet = new Uint8Array(mx * mz), widx = [];
      for (let z = 0; z < mz; z++) for (let x = 0; x < mx; x++) {
        const ix = Math.min(nx - 1, x * step), iz = Math.min(nz - 1, z * step), d = w[iz * nx + ix], k = z * mx + x;
        wet[k] = d > 1e-3 ? 1 : 0; wp[k * 3 + 1] += d;
      }
      for (let t = 0; t < idx.length; t += 3) if (wet[idx[t]] || wet[idx[t + 1]] || wet[idx[t + 2]]) widx.push(idx[t], idx[t + 1], idx[t + 2]);
      if (widx.length) {
        const wg = new THREE.BufferGeometry(); wg.setAttribute('position', new THREE.BufferAttribute(wp, 3)); wg.setIndex(widx); wg.computeVertexNormals();
        scene.add(new THREE.Mesh(wg, new THREE.MeshStandardMaterial({ color: 0x3f7fbf, roughness: 0.25, transparent: true, opacity: 0.8 })));
      }
    }
  }
  // volumes: the cells where a layer (density, or the one asked for) is above a few per cent of its largest value, as small
  // cubes coloured by it; solid cells as grey cubes
  for (const f of geo.fields.values()) {
    if (f.kind !== 'volume') continue;
    const name = color && f.layers.has(color) ? color : f.layers.has('density') ? 'density' : [...f.layers.keys()][0];
    if (!name) continue;
    const d = f.layer(name), solid = f.layers.get('solid'), [NX, NY, NZ] = f.dims;
    let hi = 0; for (const v of d) hi = Math.max(hi, Math.abs(v));
    const show = [], walls = [];
    for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
      const c = i + NX * (j + NY * k);
      if (solid && solid[c] > 0.5) walls.push(c); else if (hi > 0 && Math.abs(d[c]) > hi * 0.04) show.push(c);
    }
    const cube = new THREE.BoxGeometry(f.dx * 0.9, f.dx * 0.9, f.dx * 0.9), m = new THREE.Matrix4(), col = new THREE.Color();
    const place = (list, mat, tint) => {
      const step = Math.max(1, Math.ceil(list.length / 300000)), n = Math.ceil(list.length / step), mesh = new THREE.InstancedMesh(cube, mat, n);
      for (let q = 0; q < n; q++) {
        const c = list[q * step], i = c % NX, j = Math.floor(c / NX) % NY, k = Math.floor(c / (NX * NY));
        m.makeTranslation(f.origin[0] + (i + 0.5) * f.dx, f.origin[1] + (j + 0.5) * f.dx, f.origin[2] + (k + 0.5) * f.dx); mesh.setMatrixAt(q, m);
        if (tint) { const [r, g, b] = ramp(Math.abs(d[c]) / hi); mesh.setColorAt(q, col.setRGB(r, g, b)); }
      }
      scene.add(mesh);
    };
    if (walls.length) place(walls, new THREE.MeshStandardMaterial({ color: 0x777777, roughness: 0.9 }), false);
    if (show.length) place(show, new THREE.MeshStandardMaterial({ roughness: 1 }), true);
  }
  return { scene, P, range: colors?.range ?? null };
}

function camera(THREE, view, mn, mx, aspect) {
  const c = mn.map((v, i) => (v + mx[i]) / 2), half = mx.map((v, i) => Math.max((v - mn[i]) / 2, 1e-4)), r = Math.hypot(...half);
  if (view === 'persp') {
    // place the camera along a 3/4 direction at the distance where all eight corners of the box fit the frame
    const fov = 35, ty = Math.tan(fov / 2 * Math.PI / 180), tx = ty * aspect;
    const dir = new THREE.Vector3(0.62, 0.48, 0.62).normalize(), up = new THREE.Vector3(0, 1, 0);
    const right = new THREE.Vector3().crossVectors(up, dir).normalize(), camUp = new THREE.Vector3().crossVectors(dir, right);
    let d = 0;
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
      const o = new THREE.Vector3(sx * half[0], sy * half[1], sz * half[2]);
      const z = o.dot(dir), x = Math.abs(o.dot(right)), y = Math.abs(o.dot(camUp));
      d = Math.max(d, z + x / tx, z + y / ty);
    }
    d *= 1.06;
    const cam = new THREE.PerspectiveCamera(fov, aspect, Math.max(d - r * 1.5, d * 0.01), d + r * 2);
    cam.position.set(c[0] + dir.x * d, c[1] + dir.y * d, c[2] + dir.z * d); cam.lookAt(c[0], c[1], c[2]);
    return cam;
  }
  // orthographic: fit the two axes the view sees
  const [w, h] = view === 'top' ? [half[0], half[2]] : view === 'front' ? [half[0], half[1]] : [half[2], half[1]];
  const k = Math.max(h, w / aspect) * 1.08, cam = new THREE.OrthographicCamera(-k * aspect, k * aspect, k, -k, -r * 10, r * 10);
  if (view === 'top') { cam.position.set(c[0], c[1] + r * 2, c[2]); cam.up.set(0, 0, -1); }
  else if (view === 'front') cam.position.set(c[0], c[1], c[2] + r * 2);
  else cam.position.set(c[0] + r * 2, c[1], c[2]);
  cam.lookAt(c[0], c[1], c[2]);
  return cam;
}

// render(geo, { view: 'persp'|'top'|'front'|'side'|'sheet', width, height, color, frame, checker }) -> { png: Buffer, width, height, range }
export async function render(geo, opts = {}) {
  const view = opts.view ?? 'persp';
  if (view !== 'sheet' && !VIEWS.includes(view)) fail('bad_view', `Unknown view '${view}'.`, { hint: `Views: ${[...VIEWS, 'sheet'].join(', ')}.` });
  const W = opts.width ?? 960, H = opts.height ?? 640;
  const { THREE, renderer } = await getGpu();
  const { scene, P, range } = buildScene(THREE, geo, opts);
  const { mn, mx } = bounds(P, geo);
  const views = view === 'sheet' ? VIEWS : [view], tw = view === 'sheet' ? Math.floor(W / 2) : W, th = view === 'sheet' ? Math.floor(H / 2) : H;
  const out = new Uint8Array(W * H * 4);
  const rt = new THREE.RenderTarget(tw, th, { samples: 4, colorSpace: THREE.SRGBColorSpace });
  for (let k = 0; k < views.length; k++) {
    renderer.setRenderTarget(rt);
    renderer.render(scene, camera(THREE, views[k], mn, mx, tw / th));
    const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, tw, th);
    const ox = view === 'sheet' ? (k % 2) * tw : 0, oy = view === 'sheet' ? Math.floor(k / 2) * th : 0;
    for (let y = 0; y < th; y++) out.set(px.subarray(y * tw * 4, (y + 1) * tw * 4), ((oy + y) * W + ox) * 4);
  }
  renderer.setRenderTarget(null);
  rt.dispose();
  return { png: encodePNG(out, W, H), width: W, height: H, views, range };
}
