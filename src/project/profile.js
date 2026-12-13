// Profiling from the run log, and a memory sampler for it.
//
// DAEDALA_PROFILE=1 starts a worker thread that reads the process's resident memory every 2 ms and keeps the highest value
// since the last node began, so each cooked node's log event gets samplePeak: the true peak while it ran (the plain events
// only know the process's peak so far and how much a node raised it). Off by default: it costs a thread.
//
// profile(events): where the time and memory went, by node and by op, from the log's node events.
import { Worker } from 'node:worker_threads';

let peak = null;
export function startSampler() {
  if (peak || process.env.DAEDALA_PROFILE !== '1') return !!peak;
  try {
    const sab = new SharedArrayBuffer(8);
    peak = new Int32Array(sab);
    const w = new Worker(`const { workerData } = require('node:worker_threads'); const a = new Int32Array(workerData);
      setInterval(() => { const kb = Math.round(process.memoryUsage.rss() / 1024); if (kb > Atomics.load(a, 0)) Atomics.store(a, 0, kb); }, 2);`, { eval: true, workerData: sab });
    w.unref();
    return true;
  } catch { peak = null; return false; }
}
// at a node's start: the peak starts over from now
export function resetPeak() { if (peak) Atomics.store(peak, 0, Math.round(process.memoryUsage.rss() / 1024)); }
// at its end: the highest resident memory seen while it ran (bytes), or undefined without the sampler
export function readPeak() {
  if (!peak) return undefined;
  const now = Math.round(process.memoryUsage.rss() / 1024), kb = Math.max(Atomics.load(peak, 0), now);
  return kb * 1024;
}

// events: the log's events (readLog). Returns { cooks, nodes: [...], ops: [...], total } with cooked nodes only (cache hits
// cost next to nothing and would hide the work), sorted by `by`: 'ms' (total time) or 'peak' (memory).
export function profile(events, { by = 'ms', limit = 40 } = {}) {
  const nodes = new Map(), ops = new Map();
  let total = 0, cooked = 0, cached = 0, cachedMs = 0;
  const cooks = events.filter(e => e.type === 'cook.end').length;
  for (const e of events) {
    if (e.type !== 'node') continue;
    if (e.cached) { cached++; cachedMs += e.ms; continue; }
    cooked++; total += e.ms;
    const mem = e.samplePeak ?? null;
    const add = (m, k, init) => {
      const x = m.get(k) ?? { ...init, cooks: 0, ms: 0, maxMs: 0, peak: null, peakUp: 0, bytes: 0 };
      x.cooks++; x.ms += e.ms; x.maxMs = Math.max(x.maxMs, e.ms);
      if (mem !== null) x.peak = Math.max(x.peak ?? 0, mem);
      x.peakUp = Math.max(x.peakUp, e.peakUp ?? 0); x.bytes = Math.max(x.bytes, e.bytes ?? 0);
      m.set(k, x);
    };
    add(nodes, `${e.graph}\0${e.node}`, { graph: e.graph, node: e.node, op: e.op });
    add(ops, e.op, { op: e.op });
  }
  const order = (a, b) => (by === 'peak' ? (b.peak ?? b.peakUp) - (a.peak ?? a.peakUp) : b.ms - a.ms);
  const round = x => ({ ...x, ms: +x.ms.toFixed(1), share: total ? +(x.ms / total).toFixed(4) : 0 });
  return {
    cooks, total: { ms: +total.toFixed(1), cooked, cached, cachedMs: +cachedMs.toFixed(1) },
    nodes: [...nodes.values()].sort(order).slice(0, limit).map(round),
    ops: [...ops.values()].sort(order).slice(0, limit).map(round),
  };
}
