// kernel: your own per-element code on the GPU, written in three.js TSL. The same code runs headless here and in a page.
import { parseAttrSpec } from './modify.js';
import { settle } from '../host/gpu.js';
import { nodeMemory, plannedFits, plannedWork } from '../geo/limits.js';
import * as SH from './shapes.js';

const KINDS = { f32: { 1: 'float', 2: 'vec2', 3: 'vec4', 4: 'vec4' }, i32: { 1: 'int' }, u32: { 1: 'uint' } };

// The work a kernel does (geo/limits.js WORK_LIMITS.kernel), in point runs: every point, every iteration (one dispatch of
// the code over all of them); a few points count as KERNEL_FLOOR, what a dispatch costs however few it runs. What the code
// does for each point is the scene's own (a function only a script gives). { units, product }
const KERNEL_FLOOR = 1 << 13;
export function kernelWork(points, iterations) {
  return { units: Math.max(points, KERNEL_FLOOR) * iterations, product: `point runs (${points} points${points < KERNEL_FLOOR ? `, counted as ${KERNEL_FLOOR},` : ''} x ${iterations} iterations)` };
}

// What a kernel holds while it runs, counted from its input and settings before the GPU is asked for: every bound
// attribute's copy (a vec3's padded to four) and its GPU buffer, a read the more times it is listed; the largest written
// attribute read back (each in turn); and the attributes it adds, with the input's, held to the node's limits. What is not
// a kernel's attribute (missing, of a type it does not take, a bad spec) is left for cook to refuse, as before.
function planKernel(ctx, src, s) {
  const n = src.pointCount, words = size => n * (size === 3 ? 4 : size), bound = [];
  let values = 0, added = 0, back = 0;
  for (const t of [src.points, src.verts, src.prims]) for (const a of t.map.values()) values += a.data.length;
  for (const r of s.reads) { if (r in s.writes) continue; const a = src.points.map.get(r); if (a && KINDS[a.type]?.[a.size]) bound.push([r, a.size]); }
  for (const [w, spec] of Object.entries(s.writes)) {
    let t; try { t = parseAttrSpec(spec, w, ctx.node, 'kernel'); } catch { continue; }
    const a = src.points.map.get(w);
    if ((a && (a.type !== t.type || a.size !== t.size)) || !KINDS[t.type]?.[t.size]) continue;
    if (!a) added += n * t.size;
    bound.push([w, t.size]); back = Math.max(back, words(t.size));
  }
  plannedFits(ctx.limits, { values: values + added }, `kernel (${n} points: ${added} values added to its ${values})`);
  const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'kernel');
  for (const [name, size] of bound) mem.reserve(2 * words(size), `'${name}' on the GPU and its copy for it (${n} points x ${size === 3 ? 4 : size})`);
  if (back) mem.reserve(back, `the kernel's written attributes read back (${n} points, the largest)`);
}

const kernel = {
  name: 'kernel', version: 1, category: 'code',
  summary: 'Run per-point code on the GPU, written in three.js TSL: code(T, a) where T is the TSL namespace and a holds the attributes (a.P, a.foam...), a.index, a.count and your uniforms (a.u.name).',
  inputs: { min: 1, max: 1 },
  settings: {
    reads: { type: 'strings', default: [], doc: 'Attributes the kernel only reads. They are bound read-only: writing one fails when the shader compiles.' },
    writes: { type: 'object', check: SH.shaped(SH.record(SH.str(16), 64)), default: {}, doc: "Attributes the kernel writes, with types: { P: 'f32x3', foam: 'f32' }. Kernels support f32 (1 to 4 components), i32 and u32." },
    code: { type: 'function', required: true, doc: '(T, a) => { a.P.y.addAssign(T.sin(a.P.x.mul(a.u.freq))) }' },
    uniforms: { type: 'object', check: SH.shaped(SH.record(SH.either(SH.num(), SH.listOf(SH.num(), 16)), 256)), default: {}, doc: 'Numbers or [x, y, z] vectors available as a.u.name.' },
    iterations: { type: 'int', default: 1, min: 1, max: 100000, doc: 'Run the kernel this many times (for relaxation and other iterative passes).' },
  },
  example: "g.kernel('wave', grid, { writes: { P: 'f32x3' }, uniforms: { k: 2 }, code: (T, a) => { a.P.y.assign(T.sin(a.P.x.mul(a.u.k)).mul(0.3)) } })",
  pitfalls: ['TSL builds a shader: use T.sin, .mul, .add, .assign, not JavaScript operators on attributes.', 'Vectors of 3 are stored as 4 on the GPU; that is invisible to your code.'],
  cook: async (ctx, [src], s) => {
    if (src.pointCount) {
      const work = kernelWork(src.pointCount, s.iterations);
      plannedWork(ctx.limits, 'kernel', work.units, { where: 'kernel', product: work.product, ask: 'Fewer iterations or fewer points' });
      planKernel(ctx, src, s);
    }
    const gpu = await ctx.gpu(), T = await import('three/tsl'), THREE = gpu.THREE;
    const g = src.clone(), n = g.pointCount;
    if (!n) return g;
    const bufs = {}, specs = {};
    const bind = (name, type, size, data, readOnly) => {
      const kind = KINDS[type]?.[size];
      if (!kind) ctx.fail('unsupported_type', `Attribute '${name}' is ${type}x${size}; kernels support f32 with 1 to 4 components, i32 and u32.`);
      let init = data;
      if (size === 3) { init = new Float32Array(n * 4); for (let i = 0; i < n; i++) { init[i * 4] = data[i * 3]; init[i * 4 + 1] = data[i * 3 + 1]; init[i * 4 + 2] = data[i * 3 + 2]; } }
      else init = data.slice();
      let b = T.instancedArray(init, kind);
      if (readOnly) b = b.toReadOnly();
      bufs[name] = b; specs[name] = { type, size };
    };
    for (const r of s.reads) {
      if (r in s.writes) continue;
      const a = g.points.get(r);
      bind(r, a.type, a.size, a.data, true);
    }
    for (const [w, spec] of Object.entries(s.writes)) {
      const { type, size } = parseAttrSpec(spec, w, ctx.node, 'kernel');
      const a = g.points.has(w) ? g.points.get(w, { type, size }) : g.points.add(w, type, size);
      bind(w, type, size, a.data, false);
    }
    const u = {};
    for (const [k, v] of Object.entries(s.uniforms)) {
      if (typeof v === 'number') u[k] = T.uniform(v);
      else if (Array.isArray(v) && v.length === 3) u[k] = T.uniform(new THREE.Vector3(...v));
      else if (Array.isArray(v) && v.length === 2) u[k] = T.uniform(new THREE.Vector2(...v));
      else ctx.fail('setting_type', `Uniform '${k}' must be a number or a 2- or 3-vector.`);
    }
    const fn = T.Fn(() => {
      const a = { index: T.instanceIndex, count: n, u };
      for (const [name, b] of Object.entries(bufs)) { const e = b.element(T.instanceIndex); a[name] = specs[name].size === 3 ? e.xyz : e; }
      s.code(T, a);
    })().compute(n);
    const errors = [];
    const onError = e => errors.push(e?.error?.message ?? e?.message ?? String(e));
    gpu.device.addEventListener?.('uncapturederror', onError);
    try {
      for (let i = 0; i < s.iterations; i++) gpu.renderer.compute(fn);
      await settle(gpu);
    } finally { gpu.device.removeEventListener?.('uncapturederror', onError); }
    if (errors.length) ctx.fail('kernel_failed', `The GPU rejected the kernel: ${errors[0].split('\n').slice(0, 6).join(' ')}`, { hint: 'A write to an attribute listed only in reads shows up here as an access error. Check types: TSL needs .mul/.add, not * and +.', details: { errors: errors.slice(0, 3) } });
    for (const [w, spec] of Object.entries(s.writes)) {
      const { type, size } = parseAttrSpec(spec, w, ctx.node, 'kernel');
      const raw = await gpu.renderer.getArrayBufferAsync(bufs[w].value);
      const C = type === 'f32' ? Float32Array : type === 'i32' ? Int32Array : Uint32Array, arr = new C(raw), dst = g.points.get(w).data;
      if (size === 3) for (let i = 0; i < n; i++) { dst[i * 3] = arr[i * 4]; dst[i * 3 + 1] = arr[i * 4 + 1]; dst[i * 3 + 2] = arr[i * 4 + 2]; }
      else dst.set(arr.subarray(0, n * size));
      if (type === 'f32') for (let i = 0; i < dst.length; i++) if (!Number.isFinite(dst[i])) ctx.fail('nan_written', `The kernel wrote ${dst[i]} to '${w}' at point ${Math.floor(i / size)}.`);
    }
    return g;
  },
};

export default [kernel];
