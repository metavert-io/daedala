// Cooking: evaluate the nodes a target needs, in order, reusing anything whose key has not changed.
//
// A node's key is the hash of its op, op version, settings and its inputs' keys (Graph.keys). Results are kept in memory
// for the process and on disk under <graph folder>/.daedala/cache, so a change re-cooks only the nodes downstream of it.
// Ops marked `sideEffect` (exports) always run. Ops marked `noDiskCache` are kept in memory only.
import { mkdirSync, renameSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { asDaedalaError, DaedalaError, fail } from '../errors.js';
import { Geometry, encode, decode } from '../geo/geometry.js';
import { checkGeometry, limitsFor } from '../geo/limits.js';
import { registry } from '../ops/index.js';
import { getGpu, gpuErrorCount } from '../host/gpu.js';
import { findProjectRoot } from '../project/manifest.js';
import { startCook } from '../project/track.js';
import { readPlainFile, statePath } from '../project/confine.js';

const memo = new Map();   // key -> Geometry, for the life of the process
const memoBytes = new Map();   // key -> its cache file's size, when known

// The cache folder: <project>/.daedala/cache in a project (a folder with daedala.json, so its scenes and bake scripts share
// one cache), else .daedala/cache beside the scene file (or in the working folder for a graph built in code).
export function cacheDirFor(graph) {
  const dir = graph.file ? dirname(graph.file) : process.cwd();
  return join(findProjectRoot(dir) ?? dir, '.daedala', 'cache');
}

// cook(graph, { targets, force, cacheDir, keepGoing, log })
//   targets: node names (default: the graph's outputs, or its leaves)
//   force: ignore every cache and cook everything again
//   keepGoing: record failed assertions and continue (used by `daedala test`); other errors still stop the cook
//   limits: { points, prims, vertices, values } in place of GEO_LIMITS for every node of this cook (src/geo/limits.js)
// Returns { values: Map(name -> Geometry), nodes: [{ name, op, key, ms, cached }], asserts: [...] }
export async function cook(graph, opts = {}) {
  const { force = false, keepGoing = false, log = () => {} } = opts;
  // the project's cache, where it really is: inside the project (or, for a trusted project, where its person linked it),
  // and through MCP inside the server's root (project/confine.js); a cache folder a script names itself is its own
  // (checked once: the files are read and written in the folder this returns, not through the path again)
  const cacheDir = opts.cacheDir ?? cacheDirFor(graph);
  const cacheAt = opts.cacheDir ? cacheDir : statePath(cacheDir, "The project's cache");
  const targets = opts.targets?.length ? opts.targets : graph.outputs.length ? graph.outputs : graph.leaves();
  // the run log and the registry (see src/project/track.js): never allowed to break or slow the cook
  const track = startCook(graph, { cacheDir, explicit: !!opts.cacheDir, targets, force });
  try {
    const r = await cookNodes(graph, { force, keepGoing, log, cacheDir: cacheAt, targets, track, limits: opts.limits });
    track.end({ ok: true, asserts: r.asserts });
    return r;
  } catch (e) {
    track.end({ ok: false, error: e });
    throw e;
  }
}

async function cookNodes(graph, { force, keepGoing, log, cacheDir, targets, track, limits }) {
  for (const t of targets) graph.node(t);
  const keys = graph.keys();

  // the nodes the targets need, inputs first
  const order = [], seen = new Set();
  const visit = name => { if (seen.has(name)) return; seen.add(name); for (const i of graph.node(name).inputs) visit(i); order.push(name); };
  targets.forEach(visit);
  track.begin?.(order, keys);
  graph.lastKeys = keys;   // what recordOutput names, after this cook

  const values = new Map(), nodes = [], asserts = [];
  for (const name of order) {
    const registry = graph.ops;   // the ops this graph was built against: the core's and its project's plugins'
    const n = graph.node(name), op = registry.get(n.op), key = keys.get(name);
    const file = join(cacheDir, `${key}.dgeo`);
    track.nodeStart?.();
    const t0 = performance.now(), gpu0 = gpuErrorCount();
    let value = null, cached = null, bytes = null;
    if (!force && !op.sideEffect) {
      if (memo.has(key)) { value = memo.get(key); cached = 'memory'; bytes = memoBytes.get(key) ?? null; }
      else if (!op.noDiskCache && existsSync(file)) {
        // a plain file Daedala wrote: a link in the cache folder is never followed (it is replaced when the node is stored)
        try { const buf = readCacheFile(file); value = decode(buf); memo.set(key, value); memoBytes.set(key, bytes = buf.length); cached = 'disk'; } catch { value = null; }
      }
    }
    if (value === null) {
      const inputs = n.inputs.map(i => values.get(i));
      const reports = [];
      const ctx = {
        node: name, op: n.op, graph, key,
        gpu: getGpu,
        log: (...a) => log(`[${name}]`, ...a),
        fail: (code, message, extra = {}) => fail(code, message, { node: name, op: n.op, ...extra }),
        report: r => reports.push(r),
        output: file => track.output(file, name, key),   // an op that writes a file says so: output provenance
        outDir: join(graph.file ? dirname(graph.file) : process.cwd(), 'out'),
        keepGoing,
      };
      try {
        value = await op.cook(ctx, inputs, n.settings);
        if (!(value instanceof Geometry)) fail('bad_output', `${n.op} returned ${value?.constructor?.name ?? typeof value}, not Geometry.`, { hint: 'Ops must return a Geometry.' });
        value.validate();
        // no node's output is larger than GEO_LIMITS (or the cook's limits), unless its own settings ask for more (op.limits)
        checkGeometry(value, limitsFor(limits, op.limits?.(n.settings)), `${name} (${n.op})`);
      } catch (e) {
        throw asDaedalaError(e, name, n.op);
      }
      for (const r of reports) asserts.push({ node: name, ...r });
      if (!op.sideEffect) {
        memo.set(key, value);
        if (!op.noDiskCache) {
          mkdirSync(cacheDir, { recursive: true });
          const tmp = `${file}.${process.pid}.tmp`, buf = encode(value);
          rmSync(tmp, { force: true });
          writeFileSync(tmp, buf, { flag: 'wx' });
          renameSync(tmp, file);
          memoBytes.set(key, bytes = buf.length);
        }
      }
    }
    // (a cached result is held to this cook's limits too)
    if (cached) { try { checkGeometry(value, limitsFor(limits, op.limits?.(n.settings)), `${name} (${n.op})`); } catch (e) { throw asDaedalaError(e, name, n.op); } }
    values.set(name, value);
    const ms = +(performance.now() - t0).toFixed(1);
    nodes.push({ name, op: n.op, key: key.slice(0, 16), ms, cached: cached ?? false, points: value.pointCount, prims: value.primCount });
    track.node({ name, op: n.op, key, cached: cached ?? false, ms, points: value.pointCount, prims: value.primCount, bytes, gpu0, written: !cached && !op.sideEffect && !op.noDiskCache });
    log(`${cached ? 'cached' : 'cooked'} ${name} (${n.op}) ${ms} ms, ${value.pointCount} points, ${value.primCount} prims`);
  }
  return { values, nodes, asserts, targets };
}

export function clearMemo() { memo.clear(); memoBytes.clear(); }

// a plain file (no link at the last step, no pipe), read in full: a trusted project's own cache, so no cap beyond Node's
const readCacheFile = file => readPlainFile(file, { max: Number.MAX_SAFE_INTEGER, code: 'bad_cache_file', what: 'A cache file', encoding: null });
export { DaedalaError };
