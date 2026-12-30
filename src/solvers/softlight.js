// Path-traced light smoothed as it comes in, for a page that traces a scene live (raw WebGPU): a shader of yours sends one bounced path for every four pixels each frame, and this
// gathers them over the frames, follows them as the camera and the things move, and spreads them over the surface they lie on, never over an edge. When nothing moves, the
// picture goes on getting finer until it is the true one, as fine as
// bounced light at half the size can be.
//
// It is what is known as spatiotemporal filtering (Schied et al. 2017, "Spatiotemporal Variance-Guided Filtering"; Dammertz et al. 2010, the a-trous wavelet), kept small: fixed lengths of
// memory in place of a variance, and the whole picture followed and held to its neighbourhood's range at the end, as temporal anti-aliasing does (Karis 2014).
//
// createSoftLight(device, { mostParts, far, memory, spread }) -> soft. mostParts: how many things may move by themselves (64); far: a distance (m) from which a pixel counts as sky (40);
//   memory: how many frames bounced light is kept for while things move (12; on a moving part two thirds of it); spread: how far it is spread, in passes, each twice as wide as the last
//   (4: while things move, what is finer in the bounced light than some 40 pixels is lost; 1: some 5 pixels, and four times the noise)
// soft.size(width, height): of the picture. Makes the buffers (again), and forgets.
// soft.buffers: what your shaders fill each frame, storage buffers of a vec4f a pixel, row by row:
//   light: straight light, times the surface's colour, and what glows; w how far along the ray it is (m). colour: the surface's colour, w which part it is on (from 1; 0 stands still). facing: its normal
//   light2, colour2, facing2: the same for a picture of half the size each way, each ray through the middle of its four pixels (plus the jitter): light2 the bounced light that falls there, not yet
//   times the colour. A surface darker than 0.2 is lit as if it were 0.2 in each colour (max(c, vec3f(.2))): for a mirroring one, divide the light by that.
// soft.run(encoder, { camera, before, parts, partsBefore, still, jitter }): after your passes. camera, before: { eye, look, fov } now and a frame ago, y up, fov the tangent of half its
//   height. parts, partsBefore: Float32Arrays, twelve numbers a part: its middle, 0, its z axis, 0, its x axis, 0 (unit, square to each other). still: nothing has moved since the last frame.
//   jitter: where in its pixel this frame looked, [0..1, 0..1]
// soft.picture: the finished light, a vec4f a pixel, linear; it changes places from frame to frame, so read it after each run. soft.count: how many frames at rest are in it.
// soft.forget(): the next frame begins anew (a cut). soft.destroy()
import { refuse } from './options.js';

const SHADER = most => /* wgsl */`
struct S { size: vec2f, small: vec2f, still: f32, step: f32, far: f32, memory: f32, eye: vec4f, at: vec4f, eye0: vec4f, at0: vec4f, jitter: vec4f };
struct Part { c: vec4f, n: vec4f, x: vec4f };
@group(0) @binding(0) var<uniform> s: S;
@group(0) @binding(1) var<uniform> parts: array<Part, ${most}>;
@group(0) @binding(2) var<uniform> parts0: array<Part, ${most}>;
@group(0) @binding(3) var<storage, read> light: array<vec4f>;
@group(0) @binding(4) var<storage, read> colour: array<vec4f>;
@group(0) @binding(5) var<storage, read> facing: array<vec4f>;
@group(0) @binding(6) var<storage, read> past: array<vec4f>;
@group(0) @binding(7) var<storage, read> pastGuide: array<vec4f>; // facing then, distance then
@group(0) @binding(8) var<storage, read_write> to: array<vec4f>;
@group(0) @binding(9) var<storage, read_write> guide: array<vec4f>;
@group(0) @binding(10) var<storage, read> soft: array<vec4f>;
@group(0) @binding(11) var<storage, read> softGuide: array<vec4f>;
struct Cam { f: vec3f, r: vec3f, u: vec3f };
fn cam(eye: vec4f, at: vec4f) -> Cam { var c: Cam; c.f = normalize(at.xyz - eye.xyz); c.r = normalize(cross(c.f, vec3f(0., 1., 0.))); c.u = cross(c.r, c.f); return c; }
fn along(c: Cam, p: vec2f) -> vec3f { let q = (p * 2. - s.size) / s.size.y * vec2f(1., -1.) * s.eye.w; return normalize(c.f + c.r * q.x + c.u * q.y); } fn seen(p: vec2f) -> vec3f { return along(cam(s.eye, s.at), p); }
fn place(p: vec3f, eye: vec4f, at: vec4f) -> vec2f { let c = cam(eye, at); let v = p - eye.xyz; let z = max(dot(v, c.f), 1e-3); return (vec2f(dot(v, c.r), -dot(v, c.u)) / (z * eye.w) * s.size.y + s.size) * .5; }
// where a point was a frame ago: one of a part's, with its part
fn before(p: vec3f, id: f32) -> vec3f { if (id < .5) { return p; } let P = parts[i32(id) - 1]; let Q = parts0[i32(id) - 1]; let v = p - P.c.xyz; return Q.c.xyz + Q.x.xyz * dot(v, P.x.xyz) + cross(Q.n.xyz, Q.x.xyz) * dot(v, cross(P.n.xyz, P.x.xyz)) + Q.n.xyz * dot(v, P.n.xyz); }

// the bounced light, laid over what is remembered of the same place: only where that was as far away and faced the same way
@compute @workgroup_size(8, 8) fn keep(@builtin(global_invocation_id) id: vec3u) {
  let W = vec2i(s.small); let p = vec2i(id.xy); if (p.x >= W.x || p.y >= W.y) { return; } let i = p.y * W.x + p.x; let L = light[i]; let n = facing[i].xyz; guide[i] = vec4f(n, L.w); var h = vec4f(0.);
  if (s.still > .5) { h = past[i]; } else if (L.w < s.far) {
    let P = s.eye.xyz + seen(vec2f(p) * 2. + .5 + s.jitter.xy) * L.w; let Q = before(P, colour[i].w); let q = (vec2f(p) * 2. + 1. + place(Q, s.eye0, s.at0) - place(P, s.eye, s.at)) * .5 - .5; let away = distance(Q, s.eye0.xyz); let b = vec2i(floor(q)); let f = q - floor(q); var w = 0.;
    for (var k = 0; k < 4; k++) { let o = vec2i(k & 1, k >> 1); let e = b + o; if (e.x < 0 || e.y < 0 || e.x >= W.x || e.y >= W.y) { continue; } let j = e.y * W.x + e.x; let g = pastGuide[j]; if (abs(g.w - away) > .025 * away || dot(g.xyz, n) < .75) { continue; }
      let v = mix(1. - f.x, f.x, f32(o.x)) * mix(1. - f.y, f.y, f32(o.y)) + 1e-4; h += past[j] * v; w += v; } if (w > 0.) { h /= w; } }
  let count = min(h.w + 1., select(select(s.memory, max(1., s.memory * .667), colour[i].w > .5), 4000., s.still > .5)); to[i] = vec4f(mix(h.xyz, L.xyz, 1. / count), count); }

// spread over its own surface: five by five, s.step apart, less where the neighbour faces another way or lies off this one's plane
@compute @workgroup_size(8, 8) fn spread(@builtin(global_invocation_id) id: vec3u) {
  let W = vec2i(s.small); let p = vec2i(id.xy); if (p.x >= W.x || p.y >= W.y) { return; } let i = p.y * W.x + p.x; let g = softGuide[i]; if (g.w >= s.far) { to[i] = soft[i]; return; }
  let view = cam(s.eye, s.at); let here = along(view, vec2f(p) * 2. + .5 + s.jitter.xy) * g.w; var c = vec3f(0.); var w = 0.; var k = array<f32, 3>(.375, .25, .0625);
  for (var y = -2; y <= 2; y++) { for (var x = -2; x <= 2; x++) { let q = p + vec2i(x, y) * i32(s.step); if (q.x < 0 || q.y < 0 || q.x >= W.x || q.y >= W.y) { continue; } let j = q.y * W.x + q.x; let h = softGuide[j]; if (h.w >= s.far) { continue; }
    let off = abs(dot(along(view, vec2f(q) * 2. + .5 + s.jitter.xy) * h.w - here, g.xyz)) / (.003 * g.w); let v = k[abs(x)] * k[abs(y)] * pow(max(dot(h.xyz, g.xyz), 0.), 24.) * exp(-off) + select(0., 1e-5, x == 0 && y == 0); c += soft[j].xyz * v; w += v; } } to[i] = vec4f(c / w, soft[i].w); }

// straight light, plus the bounced light of the nearest places on the same surface, times its colour
@compute @workgroup_size(8, 8) fn join(@builtin(global_invocation_id) id: vec3u) {
  let W = vec2i(s.size); let G = vec2i(s.small); let p = vec2i(id.xy); if (p.x >= W.x || p.y >= W.y) { return; } let i = p.y * W.x + p.x; let L = light[i]; let a = colour[i]; if (L.w >= s.far) { to[i] = vec4f(L.xyz, 1.); return; }
  let n = facing[i].xyz; let q = (vec2f(p) + .5) * .5 - .5; let b = vec2i(round(q)); var c = vec3f(0.); var w = 0.; let view = cam(s.eye, s.at); let here = along(view, vec2f(p) + s.jitter.xy) * L.w;
  for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) { let e = clamp(b + vec2i(x, y), vec2i(0), G - 1); let j = e.y * G.x + e.x; let g = softGuide[j]; let o = vec2f(e) - q; let v = exp(-dot(o, o) * 1.4) * (pow(max(dot(g.xyz, n), 0.), 16.) * exp(-abs(dot(along(view, vec2f(e) * 2. + .5 + s.jitter.xy) * g.w - here, n)) / (.006 * L.w)) + 1e-5); c += soft[j].xyz * v; w += v; } }
  // while things move, a shadow's edge is made of few rays: on the same surface its neighbours' rays count too (the surface's own colour is taken out first, and put back)
  var straight = L.xyz; let own = max(a.xyz, vec3f(.02));
  if (s.still < .5 && a.w == 0. && dot(a.xyz, vec3f(1.)) > 0.) { var e = vec3f(0.); var ew = 0.; for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) { let r = clamp(p + vec2i(x, y), vec2i(0), W - 1); let j = r.y * W.x + r.x; let k = colour[j];
      if (k.w != 0. || dot(facing[j].xyz, n) < .95 || abs(light[j].w - L.w) > .03 * L.w || dot(k.xyz, vec3f(1.)) <= 0.) { continue; } let v = select(1., .6, x != 0) * select(1., .6, y != 0); e += light[j].xyz / max(k.xyz, vec3f(.02)) * v; ew += v; } } straight = e / max(ew, 1e-3) * own; }
  to[i] = vec4f(straight + select(c / w * max(a.xyz, vec3f(.2)), vec3f(0.), dot(a.xyz, vec3f(1.)) <= 0.), 1.); }

// the whole picture, laid over the last one followed to where it was, that one held to the range of what is round it now
fn low(c: vec3f) -> vec3f { return c / (1. + max(c.x, max(c.y, c.z))); } fn high(c: vec3f) -> vec3f { return c / max(1. - max(c.x, max(c.y, c.z)), 1e-3); }
fn cubic(t: f32) -> vec4f { return vec4f(((-.5 * t + 1.) * t - .5) * t, (1.5 * t - 2.5) * t * t + 1., ((-1.5 * t + 2.) * t + .5) * t, (.5 * t - .5) * t * t); }
@compute @workgroup_size(8, 8) fn follow(@builtin(global_invocation_id) id: vec3u) {
  let W = vec2i(s.size); let p = vec2i(id.xy); if (p.x >= W.x || p.y >= W.y) { return; } let i = p.y * W.x + p.x; let c = soft[i].xyz; let old = past[i]; if (s.still > .5) { let n = min(old.w + 1., 4000.); to[i] = vec4f(mix(old.xyz, c, 2. / (n + 1.)), n); return; } // (a later frame counts for more, as they are less spread: the first ones are forgotten)
  var m = vec3f(0.); var v = vec3f(0.); var near = 1e9; var nj = i; var at = p; for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) { let e = clamp(p + vec2i(x, y), vec2i(0), W - 1); let j = e.y * W.x + e.x; let k = low(soft[j].xyz); m += k; v += k * k; if (light[j].w < near) { near = light[j].w; nj = j; at = e; } } } m /= 9.; v = sqrt(max(v / 9. - m * m, vec3f(0.)));
  let P = s.eye.xyz + seen(vec2f(at) + s.jitter.xy) * near; let q = vec2f(p) + place(before(P, colour[nj].w), s.eye0, s.at0) - place(P, s.eye, s.at); if (old.w < .5 || q.x < 0. || q.y < 0. || q.x > s.size.x - 1. || q.y > s.size.y - 1.) { to[i] = vec4f(c, 1.); return; }
  let b = vec2i(floor(q)); let fx = cubic(q.x - floor(q.x)); let fy = cubic(q.y - floor(q.y)); var h = vec3f(0.); for (var y = 0; y < 4; y++) { for (var x = 0; x < 4; x++) { let e = clamp(b + vec2i(x - 1, y - 1), vec2i(0), W - 1); h += low(past[e.y * W.x + e.x].xyz) * fx[x] * fy[y]; } }
  h = clamp(h, max(m - v, vec3f(0.)), m + v); let n = min(old.w + 1., 8.); to[i] = vec4f(high(mix(h, low(c), 1. / n)), n); }
`;

const LAYOUT = { keep: { read: [3, 4, 5, 6, 7], write: [8, 9], parts: true }, spread: { read: [10, 11], write: [8] }, join: { read: [3, 4, 5, 10, 11], write: [8] }, follow: { read: [3, 4, 6, 10], write: [8], parts: true } };
const FULL = ['light', 'colour', 'facing', 'whole', 'past0', 'past1'], HALF = ['light2', 'colour2', 'facing2', 'kept0', 'kept1', 'guide0', 'guide1', 'step0', 'step1'], INPUTS = ['light', 'colour', 'facing', 'light2', 'colour2', 'facing2'];

export function createSoftLight(device, { mostParts = 64, far = 40, memory = 12, spread = 4, ...rest } = {}) {
  refuse('createSoftLight', rest); const whole = (name, v, least, most) => { if (!Number.isInteger(v) || v < least || v > most) throw new Error(`createSoftLight: ${name} must be a whole number from ${least} to ${most}, not ${v}`); };
  whole('mostParts', mostParts, 1, 1024); whole('memory', memory, 1, 4000); whole('spread', spread, 1, 6); if (!(far > 0)) throw new Error(`createSoftLight: far must be above 0, not ${far}`);
  const module = device.createShaderModule({ code: SHADER(mostParts) }), pipes = {};
  for (const [name, l] of Object.entries(LAYOUT)) { const entry = (binding, type) => ({ binding, visibility: 4, buffer: { type } }), layout = device.createBindGroupLayout({ entries: [entry(0, 'uniform'), ...(l.parts ? [entry(1, 'uniform'), entry(2, 'uniform')] : []), ...l.read.map(b => entry(b, 'read-only-storage')), ...l.write.map(b => entry(b, 'storage'))] });
    pipes[name] = { layout, pipeline: device.createComputePipeline({ layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }), compute: { module, entryPoint: name } }) }; }
  const bytes = mostParts * 48, make = (size, usage) => device.createBuffer({ size, usage }), now = make(bytes, 72), then = make(bytes, 72), settings = Array.from({ length: spread + 1 }, () => make(112, 72));
  let W = 0, H = 0, w2 = 0, h2 = 0, buf = {}, odd = 0, count = 0, fresh = true;
  const drop = () => { for (const b of Object.values(buf)) b.destroy(); buf = {}; };
  const size = (w, h) => { for (const [k, v] of [['width', w], ['height', h]]) if (!Number.isInteger(v) || v < 2 || v > 8192) throw new Error(`softlight size: ${k} must be a whole number from 2 to 8192, not ${v}`); if (w === W && h === H) return; const most = device.limits?.maxStorageBufferBindingSize ?? 2 ** 27; if (w * h * 16 > most) throw new Error(`softlight size: ${w} x ${h} needs buffers of ${w * h * 16} bytes, and this device allows ${most}`);
    W = w; H = h; w2 = Math.ceil(w / 2); h2 = Math.ceil(h / 2); drop(); for (const k of FULL) buf[k] = make(w * h * 16, 140); for (const k of HALF) buf[k] = make(w2 * h2 * 16, 140); fresh = true; count = 0; };
  const table = (name, a) => { if (!a) return null; if (!(a instanceof Float32Array) || a.length % 12 || a.length > mostParts * 12) throw new Error(`softlight run: ${name} must be a Float32Array of twelve numbers a part, at most ${mostParts} parts`); return a; };
  const run = (encoder, { camera, before = camera, parts, partsBefore = parts, still = false, jitter = [0.5, 0.5], ...odds }) => {
    refuse('softlight run', odds); if (!W) throw new Error('softlight run: call size(width, height) first'); const P = table('parts', parts), Q = table('partsBefore', partsBefore); if ((P?.length ?? 0) !== (Q?.length ?? 0)) throw new Error('softlight run: parts and partsBefore must hold the same parts, in the same order');
    if (fresh) { for (const k of ['past0', 'past1', 'kept0', 'kept1', 'guide0', 'guide1']) encoder.clearBuffer(buf[k]); still = false; } count = still ? count + 1 : 0; fresh = false; odd ^= 1;
    if (P) { device.queue.writeBuffer(now, 0, P); device.queue.writeBuffer(then, 0, Q); }
    settings.forEach((b, k) => device.queue.writeBuffer(b, 0, new Float32Array([W, H, w2, h2, still ? 1 : 0, k ? 2 ** (k - 1) : 0, far, memory, ...camera.eye, camera.fov, ...camera.look, 0, ...before.eye, before.fov, ...before.look, 0, ...jitter, 0, 0])));
    const go = (name, k, list, w, h) => { const { layout, pipeline } = pipes[name], entries = Object.entries({ 0: settings[k], ...(LAYOUT[name].parts ? { 1: now, 2: then } : {}), ...list }).map(([binding, buffer]) => ({ binding: +binding, resource: { buffer } })), c = encoder.beginComputePass(); c.setPipeline(pipeline); c.setBindGroup(0, device.createBindGroup({ layout, entries })); c.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8)); c.end(); };
    const is = odd, was = odd ^ 1, guide = buf[`guide${is}`]; go('keep', 0, { 3: buf.light2, 4: buf.colour2, 5: buf.facing2, 6: buf[`kept${was}`], 7: buf[`guide${was}`], 8: buf[`kept${is}`], 9: guide }, w2, h2);
    // (at rest the frames do the work: less and less is spread, so that what is fine comes back)
    let from = buf[`kept${is}`], to = buf.step0; const passes = count < 40 ? spread : count < 200 ? Math.min(2, spread) : count < 500 ? 1 : 0; for (let k = 1; k <= passes; k++) { go('spread', k, { 8: to, 10: from, 11: guide }, w2, h2); from = to; to = to === buf.step0 ? buf.step1 : buf.step0; }
    go('join', 0, { 3: buf.light, 4: buf.colour, 5: buf.facing, 8: buf.whole, 10: from, 11: guide }, W, H); go('follow', 0, { 3: buf.light, 4: buf.colour, 6: buf[`past${was}`], 8: buf[`past${is}`], 10: buf.whole }, W, H); };
  return { size, run, forget() { fresh = true; }, get buffers() { return Object.fromEntries(INPUTS.map(k => [k, buf[k]])); }, get picture() { return buf[`past${odd}`]; }, get count() { return count; }, destroy() { drop(); for (const b of [now, then, ...settings]) b.destroy(); W = H = 0; } };
}
