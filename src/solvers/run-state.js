// A running simulation's whole state saved, and put back in another process, so that a long run stopped partway goes on
// exactly as it would have: every storage buffer on the GPU, bit for bit, and what the solvers keep on the CPU besides
// (their counters, seeds and clocks: each solver's `runState`). Opt-in: nothing here runs, and nothing in a solver changes,
// unless a caller asks.
//
// How: trackBuffers(device), called before any solver is made, keeps the storage buffers in the order they are created.
// three makes each buffer at the first pass that uses it, in the order of the code, so the same program run again makes the
// same buffers in the same order. To put a state back: build the same solvers, take one step (any: it only makes the
// buffers), then write every buffer and every runState over what that step left. A buffer missing, extra or of another size
// is refused (the program is not the one that saved).
//
// trackBuffers(device) -> { list(): [{ buffer, size, label }], stop() }
// readBuffers(device, list, (i, offset, bytes) => {} | promise, { chunk }) : each buffer in pieces of `chunk` bytes (64 MiB),
//   one piece in memory at a time; the bytes are the callback's only until it returns
// writeBuffer(device, buffer, offset, bytes)
// saveCounters({ name: runState }) -> { name: value } and loadCounters(the same, values): plain data (numbers, typed arrays,
//   objects of them; structured-clone types), to be kept at full precision (v8.serialize in Node; JSON keeps doubles too, but
//   not typed arrays)
// uniformState(U) -> a runState of a solver's uniforms that hold a number

export function trackBuffers(device) {
  const kept = [], make = device.createBuffer.bind(device), own = Object.prototype.hasOwnProperty.call(device, 'createBuffer'), was = device.createBuffer;
  device.createBuffer = d => {
    const b = make(d);
    if (d.usage & GPUBufferUsage.STORAGE) kept.push({ buffer: b, size: d.size, label: d.label ?? '' });
    return b;
  };
  return {
    list: () => kept.slice(),
    stop() { if (own) device.createBuffer = was; else delete device.createBuffer; },
  };
}

export async function readBuffers(device, list, onPiece, { chunk = 64 * 2 ** 20 } = {}) {
  const most = list.reduce((m, b) => Math.max(m, b.size), 0), size = Math.min(chunk, most);
  if (!size) return;
  const into = device.createBuffer({ label: 'run-state read', size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  try {
    for (let i = 0; i < list.length; i++) for (let at = 0; at < list[i].size; at += size) {
      const n = Math.min(size, list[i].size - at), enc = device.createCommandEncoder();
      enc.copyBufferToBuffer(list[i].buffer, at, into, 0, n);
      device.queue.submit([enc.finish()]);
      await into.mapAsync(GPUMapMode.READ, 0, n);
      try { await onPiece(i, at, new Uint8Array(into.getMappedRange(0, n))); } finally { into.unmap(); }
    }
  } finally { into.destroy(); }
}

export async function writeBuffer(device, buffer, offset, bytes) {
  device.queue.writeBuffer(buffer, offset, bytes);
  await device.queue.onSubmittedWorkDone();
}

export const saveCounters = parts => Object.fromEntries(Object.entries(parts).map(([k, p]) => [k, p.get()]));

export function loadCounters(parts, values) {
  const a = Object.keys(parts).sort().join(), b = Object.keys(values).sort().join();
  if (a !== b) throw new Error(`loadCounters: the state holds ${b}; this run has ${a}`);
  for (const [k, p] of Object.entries(parts)) p.set(values[k]);
}

export const uniformState = U => {
  const names = Object.keys(U).filter(k => typeof U[k]?.value === 'number').sort();
  return {
    get: () => Object.fromEntries(names.map(k => [k, U[k].value])),
    set(v) { for (const k of names) { if (typeof v[k] !== 'number') throw new Error(`uniformState: no value for ${k}`); U[k].value = v[k]; } },
  };
};
