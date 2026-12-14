// Cooking: evaluate the nodes a target needs, in order, reusing anything whose key has not changed.
//
// A node's key is the hash of its op, op version, settings and its inputs' keys (Graph.keys). Results are kept in memory
// for the process and on disk under <graph folder>/.daedala/cache, so a change re-cooks only the nodes downstream of it.
// Ops marked `sideEffect` (exports) always run. Ops marked `noDiskCache` are kept in memory only.
// An op whose result carries checks of its own (the machine's interpenetration audit) gives `reports(value, settings)`:
// called for every result, cooked now or taken from a cache, so a check that failed fails every `daedala test` that reads
// it, not only the one that cooked it.
import { closeSync, readSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { asDaedalaError, DaedalaError, fail } from '../errors.js';
import { Geometry, encode, decode } from '../geo/geometry.js';
import { checkGeometry, limitsFor, nodeMemory } from '../geo/limits.js';
import { registry } from '../ops/index.js';
import { getGpu, gpuErrorCount } from '../host/gpu.js';
import { findProjectRoot } from '../project/manifest.js';
import { startCook } from '../project/track.js';
import { confine, fileIn, makeFolder, openPlainFile, realish, statePath } from '../project/confine.js';
import { runBox } from '../project/context.js';
import { inGraphLoad } from '../project/loading.js';
import { writeFileExclusive } from '../cache/writer.js';
import { DGEO_LIMITS, dgeoHeader, dgeoHeaderLength, dgeoHeaderScan, dgeoShape } from '../geo/geometry.js';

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
//   limits: { points, prims, vertices, values, chars } in place of GEO_LIMITS for every node of this cook, and a ceiling
//           no op's own settings raise them past; work: a multiplier for every op's work budget (WORK_LIMITS: the steps,
//           iterations and frames its settings ask for), at most WORK_CEILING (64) (src/geo/limits.js)
// Returns { values: Map(name -> Geometry), nodes: [{ name, op, key, ms, cached }], asserts: [...] }
// A graph cooks in its own load (project/loading.js inGraphLoad): its file (else that of the load it was built in),
// edition, plugins and --set values, as it was built. What its ops do as they cook (import a daedala:<plugin>/... module
// or resolve one, build a graph, read the params) is its own, whoever calls cook and whenever, from inside whatever
// load or cook, whatever plugins the process chose meanwhile.
export async function cook(graph, opts = {}) {
  return inGraphLoad(graph, () => cookGraph(graph, opts));
}
async function cookGraph(graph, opts) {
  const { force = false, keepGoing = false, log = () => {} } = opts;
  // the project's cache, where it really is: inside the project (or, for a trusted project, where its person linked it),
  // and through MCP inside the server's root (project/confine.js); a cache folder a script names itself is its own
  // (checked once: the files are read and written in the folder this returns, not through the path again)
  const cacheDir = opts.cacheDir ?? cacheDirFor(graph);
  // (a script's own folder resolved once too, realish: the real path the cache files are then opened at, and checked at;
  // inside an MCP server's root, a process an MCP call started included, it must be inside the root)
  const box = runBox();
  const cacheAt = !opts.cacheDir ? statePath(cacheDir, "The project's cache") : box ? confine(box, resolve(cacheDir), { what: 'The cache folder', box }) : realish(cacheDir);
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
    // what this node's result may hold: GEO_LIMITS or the cook's own, raised by what the op's settings ask for (op.limits),
    // never past the cook's own (geo/limits.js limitsFor); the op sees them as ctx.limits to check what it plans to make
    let nodeLimits;
    try { nodeLimits = limitsFor(limits, op.limits?.(n.settings)); } catch (e) { throw asDaedalaError(e, name, n.op); }
    const held = v => { try { checkGeometry(v, nodeLimits, `${name} (${n.op})`); } catch (e) { throw asDaedalaError(e, name, n.op); } };
    if (!force && !op.sideEffect) {
      if (memo.has(key)) { value = memo.get(key); cached = 'memory'; bytes = memoBytes.get(key) ?? null; held(value); }
      else if (!op.noDiskCache && existsSync(file)) {
        // a plain file Daedala wrote: a link in the cache folder is never followed (it is replaced when the node is stored);
        // its size and header are checked before its body is read (readCacheFile), and anything wrong cooks the node again.
        // What it holds is held to this cook's limits from its header, before its body is read, and again once decoded,
        // before it is kept in memory: one over them is never read in full or kept.
        let buf = null;
        try { buf = readCacheFile(file, h => held(dgeoShape(h))); value = decode(buf); } catch (e) { if (e?.code === 'over_limit') throw e; value = null; }
        if (value !== null) { held(value); memo.set(key, value); memoBytes.set(key, bytes = buf.length); cached = 'disk'; }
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
        limits: nodeLimits,   // what the result may hold: an op checks what it is about to allocate against them (plannedFits)
      };
      // what the node may hold while it cooks: its typed arrays (ctx.alloc) and what a solver or the GPU will allocate for
      // it (ctx.reserve), counted before they are made (geo/limits.js nodeMemory)
      const mem = nodeMemory(nodeLimits, `${n.op} '${name}'`);
      ctx.alloc = mem.alloc; ctx.reserve = mem.reserve;
      try {
        value = await op.cook(ctx, inputs, n.settings);
        if (!(value instanceof Geometry)) fail('bad_output', `${n.op} returned ${value?.constructor?.name ?? typeof value}, not Geometry.`, { hint: 'Ops must return a Geometry.' });
        value.validate();
        // no node's output is larger than GEO_LIMITS (or the cook's limits), unless its own settings ask for more (op.limits)
        held(value);
      } catch (e) {
        throw asDaedalaError(e, name, n.op);
      }
      for (const r of reports) asserts.push({ node: name, ...r });
      if (!op.sideEffect) {
        memo.set(key, value);
        if (!op.noDiskCache) {
          const buf = encode(value);
          // (a result larger than a cache file may be stays in memory: written, it would never be read back)
          // (only a file its reader would take back: within DGEO_LIMITS, its header's text and structure included)
          if (buf.length <= DGEO_LIMITS.bytes && fitsDgeo(buf)) {
            // (made where cook() checked it, each missing folder in its real parent: a link come onto the path since is refused,
            // never made through)
            makeFolder(cacheDir, { what: 'The cache folder', code: 'bad_cache_file' });
            // (by an exclusive temporary file and a rename, the folder checked again as it is written: it is the real
            // path statePath or realish gave)
            writeFileExclusive(fileIn(cacheDir, `${key}.dgeo`, { what: 'A cache file', real: true }), buf, { real: true });
          }
          memoBytes.set(key, bytes = buf.length);
        }
      }
    }
    // (the checks the result itself carries, cooked or cached)
    if (op.reports) {
      let rs;
      try { rs = op.reports(value, n.settings); } catch (e) { throw asDaedalaError(e, name, n.op); }
      for (const r of rs ?? []) asserts.push({ node: name, ...r });
    }
    values.set(name, value);
    const ms = +(performance.now() - t0).toFixed(1);
    nodes.push({ name, op: n.op, key: key.slice(0, 16), ms, cached: cached ?? false, points: value.pointCount, prims: value.primCount });
    track.node({ name, op: n.op, key, cached: cached ?? false, ms, points: value.pointCount, prims: value.primCount, bytes, gpu0, written: !cached && !op.sideEffect && !op.noDiskCache });
    log(`${cached ? 'cached' : 'cooked'} ${name} (${n.op}) ${ms} ms, ${value.pointCount} points, ${value.primCount} prims`);
  }
  return { values, nodes, asserts, targets };
}

export function clearMemo() { memo.clear(); memoBytes.clear(); }

// A cache file: a plain file (no link at the last step, never a pipe or a device), its size checked against
// DGEO_LIMITS.bytes and its header (length, JSON, every blob inside the file: geometry.js dgeoHeader) before its body is
// read, so a file that is not one this cook wrote (a huge one, one that claims more than it holds) is refused before
// anything is allocated for it. Then read in full: decode checks the rest. Anything wrong is bad_cache_file.
// check(header), when given, is called with the parsed header before the body is read (cook: the node's limits; the
// console's preview: GEO_LIMITS). max: the most bytes the file may be (DGEO_LIMITS.bytes, or less). The one reader of a
// .dgeo file: the cook's disk cache and the console's preview both read through it. `file` is a real path in a cache
// folder statePath checked: opened as it is, and still that file once open (confine.js openPlainFile real).
export function readCacheFile(file, check = null, { max = DGEO_LIMITS.bytes } = {}) {
  const what = 'A cache file', { fd, size } = openPlainFile(file, { code: 'bad_cache_file', what, real: true });
  const at = (buf, off, pos, n) => { for (let got = 0, k; got < n; got += k) { k = readSync(fd, buf, off + got, n - got, pos + got); if (!k) fail('bad_cache_file', `${what} (${file}) ended early.`); } };
  try {
    const cap = Math.min(max, DGEO_LIMITS.bytes);
    if (size > cap) fail('bad_cache_file', `${what} (${file}) is ${size} bytes, more than the ${cap} a cache file may be here (DGEO_LIMITS.bytes).`, { hint: 'Delete it (daedala cache --prune); the node cooks again.' });
    const head = Buffer.alloc(Math.min(size, 10));
    at(head, 0, 0, head.length);
    const hl = dgeoHeaderLength(head, size), text = Buffer.alloc(hl);
    at(text, 0, 10, hl);
    const { header } = dgeoHeader(text, size);
    check?.(header);
    const buf = Buffer.allocUnsafe(size);
    head.copy(buf, 0); text.copy(buf, 10);
    at(buf, 10 + hl, 10 + hl, size - 10 - hl);
    return buf;
  } finally { closeSync(fd); }
}
export { DaedalaError };
// would readCacheFile take this encoded geometry back? (its header's length, text and structure within DGEO_LIMITS)
function fitsDgeo(buf) {
  try { const hl = dgeoHeaderLength(buf, buf.length); dgeoHeaderScan(buf.subarray(10, 10 + hl)); return true; } catch { return false; }
}
