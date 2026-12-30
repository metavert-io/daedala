// Light for a still set, path-traced beforehand: how much light lands on each of a list of points (a light map's texels, or a
// mesh's vertices), bounced light included, kept apart for each source, so a page can dim, tint or flicker the fire, the
// window and a lamp on their own and add them up: colour * sum(level[g] * light[g]) / pi.
//
// Every surface scatters evenly (its albedo), every light is a flat panel of even brightness (a window's pane, a furnace's
// mouth), rectangular (v square to u). Light straight from the panels is sampled at each bounce, one point per group of
// lights; the bounces follow cosine-weighted directions. Units are the page's: panels in cd/m^2 give illuminance in lux.
//
// createLightBaker(gpu, { positions (xyz), indices, material (one per triangle), albedo: [[r, g, b], ...] by material,
//   lights: [{ corner, u, v, radiance: [r, g, b], group, twoSided, focus }], groups: ['fire', 'window'] })
//   -> { bake({ points (xyz), normals (xyz), samples, bounces, lift, breathe, onProgress }) -> Promise<{ light: { [group]:
//        Float32Array rgb per point }, covered: Float32Array (0..1, the share of a point's rays that met the back of a
//        surface within `near`: a texel buried in a wall), rays, seconds }>, dispose() }
//   A panel faces u x v. `focus` narrows its beam, as a grid over a lamp does: it is as bright as `radiance` straight ahead and falls as the cosine to
//   that power aside (none: even all round). `lift` (m) starts rays off the surface. `breathe` (0..1) leaves the GPU that share of the time free
//   for whatever else the machine is drawing.
// panel(light) -> { area, normal }: a light's size and facing, for checking a scene.
import { buildBVH } from '../geo/bvh.js';
import { refuse } from './options.js';

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export function panel({ u, v }) { const n = cross(u, v), area = Math.hypot(...n); return { area, normal: n.map(x => x / area) }; }

const WGSL = groups => /* wgsl */`
struct Node { a0: vec3f, ra: i32, a1: vec3f, na: i32, b0: vec3f, rb: i32, b1: vec3f, nb: i32 };
struct Tri { v: vec4f, e: vec4f, f: vec4f };
struct Light { corner: vec4f, u: vec4f, v: vec4f, radiance: vec4f };
struct Job { first: u32, count: u32, start: u32, samples: u32, bounces: u32, lights: u32, lift: f32, near: f32 };
@group(0) @binding(0) var<uniform> J: Job;
@group(0) @binding(1) var<storage, read> nodes: array<Node>;
@group(0) @binding(2) var<storage, read> tris: array<Tri>;
@group(0) @binding(3) var<storage, read> albedo: array<vec4f>;
@group(0) @binding(4) var<storage, read> lights: array<Light>;
@group(0) @binding(5) var<storage, read> pts: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> sum: array<vec4f>;
const PI = 3.14159265359; const NG = ${groups}u;
fn pcg(v: u32) -> u32 { let s = v * 747796405u + 2891336453u; let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u; return (w >> 22u) ^ w; }
var<private> seed: u32;
fn rnd() -> f32 { seed = pcg(seed); return f32(seed >> 8u) / 16777216.; }
fn box(lo: vec3f, hi: vec3f, o: vec3f, inv: vec3f, far: f32) -> f32 { let a = (lo - o) * inv; let b = (hi - o) * inv; let n = min(a, b); let x = max(a, b);
  let t0 = max(max(n.x, n.y), max(n.z, 0.)); let t1 = min(min(x.x, x.y), min(x.z, far)); return select(1e30, t0, t0 <= t1); }
// the nearest triangle (any = false) or whether there is one at all before far (any = true). -> (t, triangle, which side)
fn trace(o: vec3f, d: vec3f, far0: f32, any_: bool) -> vec3f {
  var far = far0; var hit = -1.; var side = 0.; let inv = 1. / select(d, vec3f(1e-9), abs(d) < vec3f(1e-9));
  var stack: array<i32, 40>; var sp = 0; var at = 0;
  for (var guard = 0u; guard < 4096u; guard++) {   // (a limit no real walk reaches: a bad tree must never hold the GPU)
    if (at >= 0) {
      let n = nodes[at]; var ta = box(n.a0, n.a1, o, inv, far); var tb = box(n.b0, n.b1, o, inv, far);
      var ra = n.ra; var rb = n.rb;
      if (tb < ta) { let t = ta; ta = tb; tb = t; let r = ra; ra = rb; rb = r; }
      if (ta < 1e29) { if (tb < 1e29 && sp < 40) { stack[sp] = rb; sp++; } at = ra; continue; }
    } else {
      let r = u32(-(at + 1)); let first = r >> 4u; let count = r & 15u;
      for (var k = first; k < first + count; k++) {
        let T = tris[k]; let p = cross(d, T.f.xyz); let det = dot(T.e.xyz, p); if (abs(det) < 1e-14) { continue; }
        let id = 1. / det; let s = o - T.v.xyz; let u = dot(s, p) * id; if (u < 0. || u > 1.) { continue; }
        let q = cross(s, T.e.xyz); let v = dot(d, q) * id; if (v < 0. || u + v > 1.) { continue; }
        let t = dot(T.f.xyz, q) * id; if (t > 1e-6 && t < far) { if (any_) { return vec3f(t, f32(k), 1.); } far = t; hit = f32(k); side = sign(det); }
      }
    }
    if (sp == 0) { break; } sp--; at = stack[sp];
  }
  return vec3f(far, hit, side);
}
fn basis(n: vec3f) -> mat3x3f { let s = select(-1., 1., n.z >= 0.); let a = -1. / (s + n.z); let b = n.x * n.y * a; return mat3x3f(vec3f(1. + s * n.x * n.x * a, s * b, -s * n.x), vec3f(b, s + n.y * n.y * a, -n.y), n); }
// Light on p from the panels is found two ways: aimed at a point of a panel, and by whichever panel a bounce ray happens to
// meet. Each find is weighted by how likely its way was to make it (the balance heuristic), so neither the near edge of a
// panel nor a small far one is noisy.
fn beam(co: f32, focus: f32) -> f32 { return select(1., pow(max(co, 1e-6), focus), focus > 0.); }
fn straight(p: vec3f, n: vec3f, g: u32, a: vec2f, pick: f32) -> vec3f {
  var x = pick; var L: Light; var share = 0.;
  for (var i = 0u; i < J.lights; i++) { let l = lights[i]; if (u32(l.corner.w) != g) { continue; } L = l; share = l.radiance.w; if (x < share) { break; } x -= share; }
  if (share <= 0.) { return vec3f(0.); }
  let q = L.corner.xyz + L.u.xyz * a.x + L.v.xyz * a.y; let c = cross(L.u.xyz, L.v.xyz); let area = length(c); let m = c / area;
  let v = q - p; let d2 = max(dot(v, v), 1e-10); let d = v / sqrt(d2); let ci = dot(n, d); var co = -dot(m, d); if (L.u.w > .5) { co = abs(co); }
  if (ci <= 0. || co <= 0.) { return vec3f(0.); }
  let far = sqrt(d2); if (trace(p, d, far * .9999 - 1e-4, true).y >= 0.) { return vec3f(0.); }
  let aimed = share * d2 / (area * co); return L.radiance.xyz * beam(co, L.v.w) * ci / (aimed + ci / PI);   // (radiance x cosine / density, times density / both)
}
fn met(p: vec3f, d: vec3f, ci: f32, far: f32, acc: ptr<function, array<vec3f, ${groups}>>, thr: vec3f) -> f32 {
  var near = far; var k = -1;
  for (var i = 0u; i < J.lights; i++) { let l = lights[i]; let c = cross(l.u.xyz, l.v.xyz); let k0 = dot(c, d); if (abs(k0) < 1e-12 || (k0 > 0. && l.u.w < .5)) { continue; }
    let t = dot(c, l.corner.xyz - p) / k0; if (t <= 1e-6 || t >= near) { continue; } let q = p + d * t - l.corner.xyz; let x = dot(q, l.u.xyz) / dot(l.u.xyz, l.u.xyz); let y = dot(q, l.v.xyz) / dot(l.v.xyz, l.v.xyz);
    if (x >= 0. && x <= 1. && y >= 0. && y <= 1.) { near = t; k = i32(i); } }
  if (k >= 0) { let l = lights[k]; let c = cross(l.u.xyz, l.v.xyz); let area = length(c); let co = abs(dot(c, d)) / area; let aimed = l.radiance.w * near * near / (area * co); (*acc)[u32(l.corner.w)] += thr * l.radiance.xyz * beam(co, l.v.w) * ci / (aimed + ci / PI); }
  return near;
}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= J.count) { return; } let k = J.first + id.x; let P = pts[k * 2u].xyz; let N = pts[k * 2u + 1u].xyz;
  if (dot(N, N) < .25) { return; }
  let turn = vec4f(f32(pcg(k * 4u + 1u) >> 8u), f32(pcg(k * 4u + 2u) >> 8u), f32(pcg(k * 4u + 3u) >> 8u), f32(pcg(k * 4u + 4u) >> 8u)) / 16777216.;
  var acc: array<vec3f, ${groups}>; var buried = 0.;
  for (var s = 0u; s < J.samples; s++) {
    let i = J.start + s; seed = pcg(k ^ pcg(i * 7919u + 13u));
    // the first bounce and the first look at each light are spread evenly (Kronecker sequences turned per point)
    let r = fract(turn + f32(i) * vec4f(.8566749, .7338919, .6287067, .5385973));
    var p = P + N * J.lift; var n = N;
    for (var g = 0u; g < NG; g++) { acc[g] += straight(p, n, g, fract(r.xy + f32(g) * vec2f(.37, .71)), fract(r.z + f32(g) * .59)); }
    var thr = vec3f(1.);
    for (var b = 0u; b <= J.bounces; b++) {
      let u = select(vec2f(rnd(), rnd()), fract(r.zw + vec2f(.5, .25)), b == 0u); let ph = 2. * PI * u.x; let q = sqrt(u.y);
      let ci = sqrt(max(1e-6, 1. - u.y)); let d = basis(n) * vec3f(q * cos(ph), q * sin(ph), ci); let h = trace(p, d, 1e6, false);
      let m = met(p, d, ci, h.x, &acc, thr); if (h.y < 0. || m < h.x || b == J.bounces) { break; }   // (a panel stops the ray: it is a light, not a wall)
      let T = tris[u32(h.y)]; if (b == 0u && h.z < 0. && h.x < J.near) { buried += 1.; }
      let a = albedo[u32(T.v.w)].xyz; thr *= a; let gn = normalize(cross(T.e.xyz, T.f.xyz)); n = select(gn, -gn, dot(gn, d) > 0.); p = p + d * h.x + n * J.lift;
      for (var g = 0u; g < NG; g++) { acc[g] += thr * straight(p, n, g, vec2f(rnd(), rnd()), rnd()); }
      let keep = max(thr.x, max(thr.y, thr.z)); if (b > 1u) { let c = clamp(keep * 2., .05, 1.); if (rnd() > c) { break; } thr /= c; }
    }
  }
  for (var g = 0u; g < NG; g++) { let j = k * NG + g; sum[j] += vec4f(acc[g], select(0., buried, g == 0u)); }
}`;

export function createLightBaker(gpu, { positions, indices, material, albedo, lights, groups = [...new Set(lights.map(l => l.group))], ...rest }) {
  refuse('createLightBaker', rest); lights.forEach(l => refuse('createLightBaker: a light', l, ['corner', 'u', 'v', 'radiance', 'group', 'twoSided', 'focus']));
  const dev = gpu.device, NT = (indices ? indices.length : positions.length / 3) / 3, soup = new Float32Array(NT * 9);
  for (let t = 0; t < NT * 3; t++) { const v = indices ? indices[t] : t; soup.set([positions[3 * v], positions[3 * v + 1], positions[3 * v + 2]], 3 * t); }
  const bvh = buildBVH(soup);
  const tri = new Float32Array(NT * 12);
  for (let k = 0; k < NT; k++) { const j = 9 * k, a = [...bvh.tris.subarray(j, j + 3)], e = sub(bvh.tris.subarray(j + 3, j + 6), a), f = sub(bvh.tris.subarray(j + 6, j + 9), a); tri.set([...a, material ? material[bvh.order[k]] : 0, ...e, 0, ...f, 0], 12 * k); }
  // two children to a node, their boxes in the parent; a leaf is -(first * 16 + count) - 1
  const ref = i => (bvh.links[2 * i] < 0 ? -((-(bvh.links[2 * i] + 1)) * 16 + bvh.links[2 * i + 1]) - 1 : i), inner = []; const slot = new Int32Array(bvh.nodes).fill(-1);
  for (let i = 0; i < bvh.nodes; i++) if (bvh.links[2 * i] >= 0) { slot[i] = inner.length; inner.push(i); }
  const nodes = new Float32Array(Math.max(1, inner.length) * 16), bits = new Int32Array(nodes.buffer), B = i => bvh.bounds.subarray(6 * i, 6 * i + 6);
  const put = (at, i) => { const b = B(i), r = ref(i); nodes.set([b[0], b[1], b[2]], at); bits[at + 3] = r >= 0 ? slot[i] : r; nodes.set([b[3], b[4], b[5]], at + 4); };
  if (inner.length) inner.forEach((i, k) => { put(16 * k, bvh.links[2 * i]); put(16 * k + 8, bvh.links[2 * i + 1]); });
  else { put(0, 0); bits[11] = -1; }   // (a single leaf: beside it an empty one)
  // each light's share of its group: by how much light it gives
  const power = lights.map(l => panel(l).area * (0.2126 * l.radiance[0] + 0.7152 * l.radiance[1] + 0.0722 * l.radiance[2])), total = groups.map(g => lights.reduce((a, l, i) => a + (l.group === g ? power[i] : 0), 0));
  const li = new Float32Array(Math.max(1, lights.length) * 16);
  lights.forEach((l, i) => { const g = groups.indexOf(l.group); if (g < 0) throw new Error(`createLightBaker: light ${i} is in the group '${l.group}', which is not in groups`); li.set([...l.corner, g, ...l.u, l.twoSided ? 1 : 0, ...l.v, l.focus ?? 0, ...l.radiance, total[g] > 0 ? power[i] / total[g] : 0], 16 * i); });
  const S = GPUBufferUsage, buf = (data, usage = S.STORAGE) => { const b = dev.createBuffer({ size: Math.max(16, data.byteLength), usage: usage | S.COPY_DST }); dev.queue.writeBuffer(b, 0, data); return b; };
  const fixed = [buf(nodes), buf(tri), buf(new Float32Array(albedo.flatMap(a => [...a, 0]))), buf(li)], NG = groups.length;
  const pipeline = dev.createComputePipelineAsync({ layout: 'auto', compute: { module: dev.createShaderModule({ code: WGSL(NG), label: 'lightbake' }), entryPoint: 'main' } });

  async function bake({ points, normals, samples = 256, bounces = 4, lift = 1e-3, near = 0.02, breathe = 0.35, onProgress = null, ...rest }) { refuse('bake', rest);
    const n = points.length / 3, t0 = performance.now(), pts = new Float32Array(n * 8);
    for (let i = 0; i < n; i++) { pts.set([points[3 * i], points[3 * i + 1], points[3 * i + 2], 0, normals[3 * i], normals[3 * i + 1], normals[3 * i + 2], 0], 8 * i); }
    const pb = buf(pts), sb = dev.createBuffer({ size: n * NG * 16, usage: S.STORAGE | S.COPY_SRC }), pipe = await pipeline, jobs = [];
    // small jobs, timed as they run, each about 8 ms: a long one would hold up every other window on the machine
    let per = Math.min(n, 16384), spp = 1, done = 0; const work = n * samples;
    for (let start = 0; start < samples;) {
      const s = Math.min(spp, samples - start);
      for (let first = 0; first < n; first += per) {
        const count = Math.min(per, n - first), u = new ArrayBuffer(32); new Uint32Array(u).set([first, count, start, s, bounces, lights.length]); new Float32Array(u).set([lift, near], 6);
        const ub = dev.createBuffer({ size: 32, usage: S.UNIFORM | S.COPY_DST }); dev.queue.writeBuffer(ub, 0, u);
        const bg = dev.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [ub, ...fixed, pb, sb].map((b, i) => ({ binding: i, resource: { buffer: b } })) });
        const e = dev.createCommandEncoder(), p = e.beginComputePass(); p.setPipeline(pipe); p.setBindGroup(0, bg); p.dispatchWorkgroups(Math.ceil(count / 64)); p.end();
        const t = performance.now(); dev.queue.submit([e.finish()]); await dev.queue.onSubmittedWorkDone(); const ms = performance.now() - t; ub.destroy();
        jobs.push(ms); done += count * s;
        if (breathe > 0) await new Promise(r => setTimeout(r, ms * breathe / (1 - Math.min(breathe, 0.9))));
      }
      start += s; onProgress?.(done / work);
      const ms = jobs.slice(-8).reduce((a, b) => a + b, 0) / Math.min(8, jobs.length);
      if (ms < 5) { if (per < n) per = Math.min(n, per * 2, 262144); else spp = Math.min(spp * 2, 64); } else if (ms > 14) { if (spp > 1) spp = Math.max(1, spp >> 1); else per = Math.max(2048, per >> 1); }
    }
    const rb = dev.createBuffer({ size: n * NG * 16, usage: S.COPY_DST | S.MAP_READ }), e = dev.createCommandEncoder(); e.copyBufferToBuffer(sb, 0, rb, 0, n * NG * 16); dev.queue.submit([e.finish()]);
    await rb.mapAsync(GPUMapMode.READ); const raw = new Float32Array(rb.getMappedRange()), light = Object.fromEntries(groups.map(g => [g, new Float32Array(n * 3)])), covered = new Float32Array(n);
    for (let i = 0; i < n; i++) { groups.forEach((g, j) => { const at = (i * NG + j) * 4; for (let c = 0; c < 3; c++) light[g][3 * i + c] = raw[at + c] / samples; }); covered[i] = raw[i * NG * 4 + 3] / samples; }
    rb.unmap(); for (const b of [rb, sb, pb]) b.destroy();
    return { light, covered, seconds: (performance.now() - t0) / 1000, longest: Math.max(...jobs) };
  }
  return { bake, groups, triangles: NT, nodes: inner.length, buildMs: bvh.ms, dispose() { for (const b of fixed) b.destroy(); } };
}
