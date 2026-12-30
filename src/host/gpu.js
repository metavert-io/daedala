// The GPU, headless: Dawn (npm `webgpu`) under three.js's WebGPURenderer, in plain Node. No browser, no window.
// Started on first use and shared by every op in the process. In a browser the page passes its own renderer instead.
//
// Buffer limits (DAEDALA_GPU_LIMITS, opt-in): the device asks for WebGPU's defaults unless told otherwise, 128 MiB in one
// storage binding and 256 MiB in one buffer, so one liquid's particles (48 bytes each in their largest buffer) stop at about
// 2.8 million. 'adapter' asks for the largest binding and buffer the adapter allows (4 GiB on an Apple M5 Pro); a number
// asks for that many MiB of each, within what the adapter allows; unset, '' or 'default' keeps WebGPU's defaults. Only the
// sizes of buffers change: what a run computes does not, and the ops that size themselves to the device (the liquid's
// automatic capacity) hold more. The device's limits are in getGpu()'s info.limits.
import { DaedalaError } from '../errors.js';

const MIB = 1024 * 1024;
/** The limits the device asks for, from DAEDALA_GPU_LIMITS and the adapter's own: {} (WebGPU's defaults) or
 *  { maxStorageBufferBindingSize, maxBufferSize }. Throws a DaedalaError (setting_range) for a value it cannot read. */
export function gpuLimitsWanted(env = process.env, adapterLimits = {}) {
  const v = String(env.DAEDALA_GPU_LIMITS ?? '').trim().toLowerCase();
  if (v === '' || v === 'default') return {};
  const most = { maxStorageBufferBindingSize: adapterLimits.maxStorageBufferBindingSize ?? 2 ** 27, maxBufferSize: adapterLimits.maxBufferSize ?? 2 ** 28 };
  if (v === 'adapter') return most;
  const mib = Number(v);
  if (!(Number.isFinite(mib) && mib >= 128)) throw new DaedalaError('setting_range', `DAEDALA_GPU_LIMITS is '${env.DAEDALA_GPU_LIMITS}': give 'adapter', 'default', or a size in MiB of at least 128.`, { hint: "DAEDALA_GPU_LIMITS=adapter asks for the largest buffers the GPU allows; unset it for WebGPU's defaults." });
  // (a binding is a whole number of 4-byte words)
  const bytes = Math.floor(mib * MIB / 4) * 4;
  return { maxStorageBufferBindingSize: Math.min(bytes, most.maxStorageBufferBindingSize), maxBufferSize: Math.min(bytes, most.maxBufferSize) };
}

let pending = null;
let gpuErrors = 0;
// How many errors the device has reported so far (validation, out of memory), for the run log.
export const gpuErrorCount = () => gpuErrors;

export function getGpu() {
  if (!pending) pending = start().catch(e => { pending = null; throw e; });
  return pending;
}

// DAEDALA_NO_GPU=1 makes the GPU unavailable, as on a machine with no adapter: to check what runs without one (CI does).
export const gpuTurnedOff = (env = process.env) => !!env.DAEDALA_NO_GPU && env.DAEDALA_NO_GPU !== '0';

// Every way the GPU can fail to start is a gpu_unavailable error whose details.reason says which (`daedala doctor` explains
// each): turned_off, no_package (the webgpu package would not load), no_adapter (Dawn found no GPU it can use), no_device,
// webgl (three.js fell back to WebGL).
const unavailable = (reason, message, hint, extra = {}) => new DaedalaError('gpu_unavailable', message, { hint, details: { reason, ...extra } });

async function start() {
  if (gpuTurnedOff()) throw unavailable('turned_off', 'The GPU is turned off here (DAEDALA_NO_GPU is set).', 'Unset DAEDALA_NO_GPU to use the GPU. Without it, ops that run on the GPU (simulations, erosion, render) cannot cook; everything else works.');
  const THREE = await import('three/webgpu');
  let adapterInfo = null, requiredLimits = {};
  if (typeof window === 'undefined') {
    let webgpu;
    try { webgpu = await import('webgpu'); } catch (e) {
      throw unavailable('no_package', `Could not load the WebGPU package for Node: ${e.message}`, `Run npm install again; the "webgpu" package provides Dawn for macOS, Linux and Windows (x64 and arm64). This machine is ${process.platform}-${process.arch}.`);
    }
    const { create, globals } = webgpu;
    Object.assign(globalThis, globals);
    if (!globalThis.navigator) globalThis.navigator = {};
    if (!globalThis.navigator.gpu) Object.defineProperty(globalThis.navigator, 'gpu', { value: create([]), configurable: true });
    globalThis.self ??= globalThis;
    // three's animation loop wants these even when nothing is drawn to a screen
    // (unref'd: three keeps its loop running, and that alone must not keep Node from exiting)
    globalThis.requestAnimationFrame ??= cb => setTimeout(() => cb(performance.now()), 16).unref();
    globalThis.cancelAnimationFrame ??= id => clearTimeout(id);
    // ask for an adapter first, so "no GPU here" is told apart from a GPU that failed to start
    let adapter = null;
    try { adapter = await globalThis.navigator.gpu.requestAdapter(); } catch (e) {
      throw unavailable('no_adapter', `Dawn could not look for a GPU: ${e.message}`, 'Run `daedala doctor` for what to do on this system.');
    }
    if (!adapter) throw unavailable('no_adapter', 'No WebGPU adapter: Dawn found no GPU it can use on this machine.', 'Run `daedala doctor` for what to do on this system.');
    requiredLimits = gpuLimitsWanted(process.env, adapter.limits);
    const i = adapter.info ?? {};
    adapterInfo = { vendor: i.vendor, architecture: i.architecture, device: i.device, description: i.description, ...(i.isFallbackAdapter ? { fallback: true } : {}) };
  }
  const canvas = { style: {}, width: 1, height: 1, getContext: () => null, addEventListener() {}, removeEventListener() {}, setAttribute() {} };
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: false, requiredLimits });
  try { await renderer.init(); } catch (e) {
    const noAdapter = /adapter/i.test(String(e?.message));
    throw unavailable(noAdapter ? 'no_adapter' : 'no_device', `WebGPU did not start: ${e.message}`, 'Daedala needs a GPU with WebGPU support (Metal on macOS, Vulkan on Linux, D3D12 on Windows). Run `daedala doctor`.');
  }
  if (!renderer.backend?.isWebGPUBackend) throw unavailable('webgl', 'three.js fell back to WebGL; Daedala needs WebGPU.', 'Run `daedala doctor`.');
  renderer.backend.device?.addEventListener?.('uncapturederror', () => { gpuErrors++; });
  const info = adapterInfo ?? renderer.backend.adapter?.info ?? {}, DL = renderer.backend.device?.limits ?? {};
  const limits = { storageBinding: DL.maxStorageBufferBindingSize, buffer: DL.maxBufferSize, ...(Object.keys(requiredLimits).length ? { raised: true } : {}) };
  return { THREE, renderer, device: renderer.backend.device, info: { vendor: info.vendor, architecture: info.architecture, ...(info.device ? { device: info.device } : {}), description: info.description, ...(info.fallback ? { fallback: true } : {}), limits } };
}

// Wait for queued GPU work (compute dispatches) to finish.
export async function settle(gpu) { await gpu.device.queue.onSubmittedWorkDone(); }

// Release the GPU so the process can exit (tests, long-lived hosts switching devices). getGpu() starts a new one after this.
export async function closeGpu() {
  if (!pending) return;
  const p = pending;
  pending = null;
  let gpu;
  try { gpu = await p; } catch { return; }
  gpu.renderer.setAnimationLoop?.(null);
  gpu.renderer.dispose?.();
  gpu.device.destroy?.();
}

// Run GPU work and turn any validation or out-of-memory error the device reports meanwhile into a DaedalaError (three.js
// would only print it, on every dispatch, and the op would go on with wrong results).
export async function trapGpuErrors(gpu, what, fn) {
  const errors = [];
  const onError = e => errors.push(e?.error?.message ?? e?.message ?? String(e));
  gpu.device.addEventListener?.('uncapturederror', onError);
  let out;
  try {
    out = await fn();
    await settle(gpu);
  } finally { gpu.device.removeEventListener?.('uncapturederror', onError); }
  if (errors.length) throw new DaedalaError('gpu_error', `The GPU rejected ${what}: ${errors[0].split('\n').slice(0, 4).join(' ')}`, { hint: 'This is a bug in the op or a device limit; `daedala doctor` shows the device.', details: { errors: errors.slice(0, 3), count: errors.length } });
  return out;
}
