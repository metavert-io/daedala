// What a cook leaves behind for the project: events in the run log, and the project in the registry. cook() calls
// startCook() and reports each node to the tracker it returns; nothing here may throw into a cook.
import { cookLocation, runContext } from './context.js';
import { logEvent, flushLog, loggingOff } from './log.js';
import { ensureRegistered } from './registry.js';
import { gpuErrorCount } from '../host/gpu.js';
import { IndexUpdate, indexFileFor, pruneCache as pruneCacheSync, cacheCap, cacheEntries } from './cacheindex.js';
import { readManifest } from './manifest.js';
import { snapshotGraph } from './snapshots.js';
import { engineCodeHash, engineOf } from '../graph/graph.js';
import { fileURLToPath } from 'node:url';
import { recordOpOutputs } from './outputs.js';
import { startSampler, resetPeak, readPeak } from './profile.js';

let cookSeq = 0;
const NOOP = { node() {}, end() {}, output() {}, location: null };

export function startCook(graph, { cacheDir, explicit, targets, force }) {
  try {
    const loc = cookLocation(graph, cacheDir, explicit);
    if (loc.root) ensureRegistered(loc.root, runContext().command?.startsWith('bake') ? 'bake' : 'cook');
    return new CookTracker(graph, loc, { targets, force, cacheDir });
  } catch { return NOOP; }
}

class CookTracker {
  constructor(graph, loc, { targets, force, cacheDir }) {
    this.graph = graph; this.location = loc; this.dir = loggingOff() ? null : loc.state; this.cook = `c${++cookSeq}`; this.t0 = performance.now();
    this.index = new IndexUpdate(indexFileFor(loc.state, cacheDir)); this.cacheDir = cacheDir;
    this.outputs = [];
    graph.lastState = loc.state;
    this.sampling = startSampler();
    this.cooked = 0; this.cached = 0; this.written = 0; this.peak = maxRss();
    this.started = false; this.targets = targets; this.force = force;
  }
  // called once the cook knows what it will evaluate
  begin(order, keys) {
    let snapshot = null;
    try { if (keys) snapshot = snapshotGraph(this.location.state, this.graph, keys); } catch { /* snapshots are a record, not part of the cook */ }
    if (!this.dir) return;
    try {
      this.started = true;
      logEvent(this.dir, { type: 'cook.start', graph: this.graph.name, cook: this.cook, file: this.graph.file ?? null, targets: this.targets, force: !!this.force, nodes: order.length, ...(snapshot ? { snapshot } : {}) });
    } catch { /* never break a cook */ }
  }
  // before each node (the memory sampler's peak starts over)
  nodeStart() { if (this.sampling) resetPeak(); }
  // { name, op, key, cached, ms, points, prims, bytes, gpu0 }
  node(n) {
    if (this.sampling && !n.cached) n.samplePeak = readPeak();
    try {
      n.cached ? this.cached++ : this.cooked++;
      if (n.written) this.written += n.bytes ?? 0;
      if (n.written) this.index.made(n.key, { graph: this.graph.name, node: n.name, op: n.op, bytes: n.bytes, ms: n.ms, engine: engineCodeHash() });
      else if (n.cached) this.index.used(n.key, { graph: this.graph.name, node: n.name, op: n.op, bytes: n.bytes });
      if (!this.dir) return;
      const e = { type: 'node', graph: this.graph.name, cook: this.cook, node: n.name, op: n.op, key: n.key.slice(0, 16), cached: n.cached, ms: n.ms, points: n.points, prims: n.prims };
      if (n.bytes !== undefined && n.bytes !== null) e.bytes = n.bytes;
      if (!n.cached) {
        const peak = maxRss();
        e.rss = process.memoryUsage.rss(); e.peak = peak; if (peak > this.peak) { e.peakUp = peak - this.peak; this.peak = peak; }
        if (n.samplePeak !== undefined) e.samplePeak = n.samplePeak;
        const ge = gpuErrorCount() - (n.gpu0 ?? 0); if (ge > 0) e.gpuErrors = ge;
      }
      logEvent(this.dir, e);
    } catch { /* never break a cook */ }
  }
  output(file, node, key) { this.outputs.push({ file, graph: this.graph.name, node, key }); }
  end({ ok, error, asserts = [] }) {
    try { this.index.flush(); } catch { /* the index is advisory */ }
    if (ok) autoPrune(this.location, this.cacheDir);
    if (this.written) keepUnderCap(this.location, this.cacheDir, this.written);
    // outside a project, the folder holding the .daedala state folder stands for it
    try { recordOpOutputs(this.location.state, this.location.root ?? this.location.state.replace(/[\\/]\.daedala$/, ''), this.outputs); } catch { /* a record, not part of the cook */ }
    if (!this.dir) return;
    try {
      if (!this.started) this.begin([]);
      for (const a of asserts) logEvent(this.dir, { type: 'assert', graph: this.graph.name, cook: this.cook, node: a.node, ok: a.ok, ...(a.known ? { known: a.known } : {}), checks: a.checks?.map(c => ({ expect: c.expect, ok: c.ok })), ...(a.values ? { values: a.values } : {}) });
      const passed = asserts.filter(a => a.ok).length, known = asserts.filter(a => !a.ok && a.known).length;
      logEvent(this.dir, {
        type: 'cook.end', graph: this.graph.name, cook: this.cook, ok, ms: +(performance.now() - this.t0).toFixed(1), cooked: this.cooked, cached: this.cached,
        asserts: { passed, failed: asserts.length - passed - known, known },
        ...(error ? { error: errorJSON(error) } : {}),
      });
      flushLog(this.dir);
    } catch { /* never break a cook */ }
  }
}

const maxRss = () => process.resourceUsage().maxRSS * 1024;
const errorJSON = e => {
  const j = typeof e?.toJSON === 'function' ? e.toJSON() : { code: 'crash', message: String(e?.message ?? e) };
  const { details, ...rest } = j;
  return details?.pointer ? { ...rest, pointer: details.pointer } : rest;
};

// After a cook that wrote to the cache (it may have failed later): when the cache is over its cap (cacheCap: 5 GB unless
// DAEDALA_CACHE_MAX or the project's daedala.json cache.maxSize says otherwise), the least recently used entries go until it
// fits, except what anything wrote or used in the last half hour (another process may be cooking with it). Counting the
// cache's files costs a few milliseconds per thousand entries, so a long-lived process (the console, the MCP server) checks
// a folder at most once a minute; what it wrote meanwhile is counted at the next check.
const CAP_EVERY = 60e3;
const capChecks = new Map();   // cacheDir -> { at, pending }
export function keepUnderCap(loc, cacheDir, written = 0, { now = Date.now(), force = false } = {}) {
  try {
    const c = capChecks.get(cacheDir) ?? { at: 0, pending: 0 };
    c.pending += written; capChecks.set(cacheDir, c);
    if (!force && now - c.at < CAP_EVERY) return null;
    let manifest = null;
    if (loc?.root) try { manifest = readManifest(loc.root).manifest; } catch { /* a broken manifest: the default cap */ }
    const cap = cacheCap({ manifest });
    c.at = now; c.pending = 0;
    if (cap.bytes === null) return null;
    const index = indexFileFor(loc.state, cacheDir), { entries } = cacheEntries(cacheDir, index), size = entries.reduce((a, e) => a + e.bytes, 0);
    if (size <= cap.bytes) return null;
    const r = pruneCacheSync(cacheDir, index, { maxBytes: cap.bytes });
    if (r.removed) logEvent(loc.state, { type: 'cache.prune', removed: r.removed, bytes: r.bytes, why: `over its cap of ${cap.setting} (automatic, least recently used first)`, cap: cap.bytes, from: cap.from });
    return r;
  } catch { return null; /* pruning is housekeeping, never part of the cook */ }
}

// After a cook that succeeded in a project: once per process, its cache loses the entries an older engine made (they can
// never be hit again), except what anything wrote or used in the last half hour. DAEDALA_AUTO_PRUNE=0 turns it off.
const pruned = new Set();
let ownEngine = null;
function autoPrune(loc, cacheDir) {
  if (!loc?.root || process.env.DAEDALA_AUTO_PRUNE === '0' || pruned.has(cacheDir)) return;
  pruned.add(cacheDir);
  try {
    ownEngine ??= engineOf(fileURLToPath(new URL('..', import.meta.url)));
    const r = pruneCacheSync(cacheDir, indexFileFor(loc.state, cacheDir), { stale: ownEngine });
    if (r.removed) logEvent(loc.state, { type: 'cache.prune', removed: r.removed, bytes: r.bytes, why: 'stale engine (automatic)' });
  } catch { /* pruning is housekeeping, never part of the cook */ }
}
