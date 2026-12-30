// A run's state saved and put back (src/solvers/run-state.js), on a stand-in device: which buffers are kept, the pieces they
// are read in, and what is refused. (That a restarted run is the unbroken one, bit for bit, is measured on a real run.)
import test from 'node:test';
import assert from 'node:assert/strict';
import { trackBuffers, readBuffers, writeBuffer, saveCounters, loadCounters, uniformState } from '../../src/solvers/run-state.js';

globalThis.GPUBufferUsage ??= { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 };
globalThis.GPUMapMode ??= { READ: 1 };
class Device {
  constructor() {
    this.queue = { submit: l => l.forEach(f => f()), writeBuffer: (b, at, bytes) => b.data.set(bytes, at), onSubmittedWorkDone: async () => {} };
  }
  createBuffer(d) { const data = new Uint8Array(d.size); return { data, size: d.size, async mapAsync() {}, getMappedRange: (a, n) => data.buffer.slice(a, a + n), unmap() {}, destroy() {} }; }
  createCommandEncoder() { const does = []; return { copyBufferToBuffer: (a, at, b, to, n) => does.push(() => b.data.set(a.data.subarray(at, at + n), to)), finish: () => () => does.forEach(f => f()) }; }
}
const S = () => GPUBufferUsage.STORAGE;

test('run-state: the storage buffers in the order they are made, read in pieces and written back', async () => {
  const device = new Device(), kept = trackBuffers(device);
  const a = device.createBuffer({ size: 40, usage: S(), label: 'a' });
  device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM });
  const b = device.createBuffer({ size: 12, usage: S() | GPUBufferUsage.COPY_DST });
  kept.stop();
  device.createBuffer({ size: 8, usage: S() });
  assert.deepEqual(kept.list().map(q => [q.size, q.label]), [[40, 'a'], [12, '']]);
  a.data.forEach((_, i) => { a.data[i] = i + 1; }); b.data.fill(7);
  const got = [[], []], sizes = [];
  await readBuffers(device, kept.list(), (i, at, bytes) => { assert.equal(at, got[i].length); got[i].push(...bytes); sizes.push(bytes.length); }, { chunk: 16 });
  assert.deepEqual(sizes, [16, 16, 8, 12]);
  assert.deepEqual(got, [[...a.data], [...b.data]]);
  const was = [...a.data]; a.data.fill(0);
  await writeBuffer(device, a, 0, Uint8Array.from(was));
  assert.deepEqual([...a.data], was);
});

test('run-state: counters and uniforms come back as they were, and another run\'s are refused', () => {
  let seed = 5;
  const U = { time: { value: 0.1 + 0.2 }, dt: { value: 1 / 60 }, origin: { value: { x: 1 } } };
  const parts = { liquid: { get: () => ({ seed }), set(v) { seed = v.seed; } }, U: uniformState(U) };
  const s = saveCounters(parts);
  assert.deepEqual(s, { liquid: { seed: 5 }, U: { dt: 1 / 60, time: 0.1 + 0.2 } });
  seed = 9; U.time.value = 4;
  loadCounters(parts, s);
  assert.equal(seed, 5); assert.equal(U.time.value, 0.1 + 0.2);
  assert.throws(() => loadCounters(parts, { liquid: { seed: 1 } }), /this run has/);
  assert.throws(() => parts.U.set({ time: 1 }), /no value for dt/);
});
