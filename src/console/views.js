// What the console's views need that no single command gives: a graph's nodes with their cache state, timing and why each
// re-cooked; a project card's checks and thumbnail; the benchmarks' budgets. Each reads the same files the commands do
// (the cache folder and its index, the run log, the graph snapshots) and changes nothing.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { findProjectRoot, readManifest } from '../project/manifest.js';
import { thumbnailInfo } from '../project/thumbnail.js';
import { readLog, tailLog } from '../project/log.js';
import { readIndex, indexFileFor } from '../project/cacheindex.js';
import { readSnapshot } from '../project/snapshots.js';
import { registry as opRegistry } from '../ops/index.js';
import { cacheSummary } from '../project/show.js';
import { pageStatus } from '../project/page.js';
import { statePath } from '../project/confine.js';

export const cacheDirOfScene = sceneAbs => join(findProjectRoot(dirname(sceneAbs)) ?? dirname(sceneAbs), '.daedala', 'cache');
export const stateOfScene = sceneAbs => dirname(cacheDirOfScene(sceneAbs));

// g: `daedala graph <scene> --json`'s result. jobs: the console's running jobs (for the nodes being cooked now).
// Each node: state cached (its key has a cache file) | memory (cooked with this key, kept in memory only: exports and
// ops that are never stored) | stale (not cooked with its current key) | failed (the graph's last cook failed here) |
// cooking (a running job is cooking this graph and has not reached it).
export function graphState(sceneAbs, g, { jobs = [] } = {}) {
  const cacheDir = cacheDirOfScene(sceneAbs), state = dirname(cacheDir);
  // what is in the cache, where it really is (project/confine.js: never through a link out of an untrusted project)
  const cacheAt = statePath(cacheDir, "The project's cache");
  const files = new Map();
  try { for (const e of readdirSync(cacheAt, { withFileTypes: true })) if (e.isFile() && e.name.endsWith('.dgeo')) files.set(e.name.slice(0, 16), e.name); } catch { /* not cooked yet */ }
  const index = new Map();
  for (const [k, e] of Object.entries(readIndex(indexFileFor(state, cacheDir)).entries)) index.set(k.slice(0, 16), { key: k, ...e });
  const events = readLog(state, { graph: g.graph, limit: 20000 });
  const byNode = new Map(), lastOf = new Map();
  let lastCook = null, lastStart = null;
  for (const e of events) {
    if (e.type === 'node') { lastOf.set(e.node, e); const m = byNode.get(e.node) ?? new Map(); m.set(e.key, e); if (!e.cached) m.set(`cooked:${e.key}`, e); byNode.set(e.node, m); }
    else if (e.type === 'cook.end') lastCook = e;
    else if (e.type === 'cook.start') lastStart = e;
  }
  const asserts = new Map();
  for (const e of events) if (e.type === 'assert') asserts.set(e.node, e);
  const snap = (() => { try { return readSnapshot(state, g.graph); } catch { return null; } })();
  const why = new Map();
  for (const h of snap?.history ?? []) for (const c of h.changed ?? []) { const l = why.get(c.node) ?? []; if (l.length < 6) l.push({ ...c, ts: h.ts, source: h.source, run: h.run, hash: h.hash }); why.set(c.node, l); }
  const added = new Map();
  for (const h of [...(snap?.history ?? [])].reverse()) for (const n of h.added ?? []) added.set(n, { ts: h.ts, source: h.source, hash: h.hash });

  // a running job cooking this graph: the nodes it has reached
  const live = jobs.flatMap(j => {
    const ev = j.events.filter(e => e.type === 'log' && e.event.graph === g.graph);
    if (!ev.some(e => e.event.type === 'cook.start')) return [];
    const ended = ev.some(e => e.event.type === 'cook.end');
    return ended ? [] : [{ job: j.id, reached: new Set(ev.filter(e => e.event.type === 'node').map(e => e.event.node)) }];
  });
  const failedNode = lastCook && !lastCook.ok ? lastCook.error?.node ?? null : null;
  // the last cook of this graph, node by node in the order it ran (for the replay)
  const lastNodes = lastStart ? events.filter(e => e.type === 'node' && e.run === lastStart.run && e.cook === lastStart.cook).map(e => ({ node: e.node, op: e.op, ms: e.ms, cached: e.cached, ts: e.ts, bytes: e.bytes ?? null })) : [];
  // each op's kind (category): this Daedala's registry; a plugin's or a newer op's is 'other'
  const categories = {};
  for (const n of g.nodes) categories[n.op] ??= opRegistry.get(n.op)?.category ?? (n.plugin ? 'plugin' : 'other');

  const nodes = {};
  for (const n of g.nodes) {
    const file = files.get(n.key), ix = index.get(n.key), m = byNode.get(n.name), withKey = m?.get(n.key), cooked = m?.get(`cooked:${n.key}`), last = lastOf.get(n.name);
    let st = file ? 'cached' : withKey ? 'memory' : 'stale';
    if (!file && failedNode === n.name) st = 'failed';
    if (live.some(l => !l.reached.has(n.name))) st = 'cooking';
    let bytes = ix?.bytes ?? null;
    if (bytes === null && file) { try { bytes = statSync(join(cacheAt, file)).size; } catch { /* gone */ } }
    nodes[n.name] = {
      state: st, key: n.key, bytes, ms: cooked?.ms ?? ix?.ms ?? null, points: (cooked ?? withKey)?.points ?? null, prims: (cooked ?? withKey)?.prims ?? null,
      made: ix?.made ?? cooked?.ts ?? null, lastUsed: ix?.lastUsed ?? null,
      last: last ? { ts: last.ts, source: last.source, ...(last.agent ? { agent: last.agent } : {}), run: last.run, cached: last.cached, ms: last.ms, key: last.key } : null,
      why: why.get(n.name) ?? [], ...(added.has(n.name) ? { added: added.get(n.name) } : {}),
      ...(asserts.has(n.name) ? { assert: (({ ok, known, checks, values, ts, source }) => ({ ok, known, checks, values, ts, source }))(asserts.get(n.name)) } : {}),
      ...(failedNode === n.name && lastCook?.error ? { error: lastCook.error } : {}),
    };
  }
  return {
    graph: g.graph, scene: sceneAbs, cacheDir, state, nodes,
    lastCook: lastCook ? { ts: lastCook.ts, ok: lastCook.ok, ms: lastCook.ms, cooked: lastCook.cooked, cached: lastCook.cached, source: lastCook.source, ...(lastCook.agent ? { agent: lastCook.agent } : {}), run: lastCook.run, ...(lastCook.error ? { error: lastCook.error } : {}) } : null,
    lastStart: lastStart ? { ts: lastStart.ts, run: lastStart.run } : null,
    lastNodes, categories,
    snapshot: snap ? { hash: snap.hash, ts: snap.ts, engine: snap.engine } : null,
    versions: (snap?.history ?? []).map(h => ({ hash: h.hash, ts: h.ts, run: h.run, source: h.source, ...(h.agent ? { agent: h.agent } : {}), nodes: h.nodes, added: h.added?.length ?? 0, removed: h.removed?.length ?? 0, changed: h.changed?.length ?? 0 })),
    cooking: live.map(l => l.job),
  };
}

// ------------------------------------------------------------------ project cards
// The thumbnail is the one the project declares in daedala.json ("thumbnail"); the console never renders one.
export function projectThumb(root) {
  try { const t = thumbnailInfo(root, readManifest(root).manifest); return t; } catch { return null; }
}

// The latest result of every check (assert node) in the end of the log: { passed, failed, known, total, ts }.
export function checksSummary(state) {
  const latest = new Map();
  for (const e of tailLog(state, { bytes: 1 << 20 })) if (e.type === 'assert') latest.set(`${e.graph}\0${e.node}`, e);
  let passed = 0, failed = 0, known = 0, ts = null;
  for (const e of latest.values()) { if (e.ok) passed++; else if (e.known) known++; else failed++; if (!ts || e.ts > ts) ts = e.ts; }
  return { passed, failed, known, total: latest.size, ts };
}

export function projectCard(root) {
  const state = join(root, '.daedala');
  const t = existsSync(root) ? projectThumb(root) : null;
  let page = null;
  if (existsSync(root)) { try { const st = pageStatus(root); if (st.viewable) page = { built: st.built, stale: st.stale, canBuild: st.canBuild, needsBake: st.needsBake }; } catch { /* no page */ } }
  return { dir: root, missing: !existsSync(root), checks: checksSummary(state), cache: cacheSummary(join(state, 'cache')), thumb: t ? (({ file, ...x }) => x)(t) : null, page };
}

// ------------------------------------------------------------------ benchmark budgets
// The budgets in a Daedala checkout's test/bench (not in an installed copy): withinBudget(t, 'name', value, budget, ...)
// and the hard-surface cases' budget tables.
export function benchBudgets(daedalaRoot) {
  const dir = join(daedalaRoot, 'test', 'bench');
  if (!existsSync(dir)) return { available: false, dir, budgets: [] };
  const budgets = [];
  // test/bench/*.bench.js run with npm test; test/bench/heavy/ (the hard-surface sizes) run on their own
  const files = [...readdirSync(dir).filter(x => x.endsWith('.bench.js')).sort(), ...(existsSync(join(dir, 'heavy')) ? readdirSync(join(dir, 'heavy')).filter(x => x.endsWith('.bench.js')).sort().map(x => `heavy/${x}`) : [])];
  for (const f of files) {
    let text = '';
    try { text = readFileSync(join(dir, f), 'utf8'); } catch { continue; }
    for (const m of text.matchAll(/withinBudget\(\s*t\s*,\s*(['`])([^'`]+)\1\s*,\s*[^,]+,\s*(\d+(?:\.\d+)?)\s*(?:,\s*(['`])([^'`]*)\4)?\s*(?:,\s*'([^']*)')?/g)) budgets.push({ file: f, name: m[2], budget: Number(m[3]), unit: m[6] ?? 'ms', note: m[5] ?? null });
    for (const m of text.matchAll(/op:\s*'([^']+)'[^}]*?what:\s*'([^']*)'[\s\S]*?budget:\s*\{([^}]*)\}/g)) {
      for (const b of m[3].matchAll(/'([^']+)':\s*(\d+)/g)) budgets.push({ file: f, name: `${m[1]} ${b[1]}`, budget: Number(b[2]), unit: 'ms', note: m[2], optional: true });
    }
  }
  return { available: true, dir, budgets };
}

// Measured values from a benchmark run's output ('name: 512.3 ms (budget 1400 ms)').
export function parseBenchOutput(lines) {
  const out = [];
  for (const l of lines) {
    const m = /([^\s#ℹ].*?):\s+(\d+(?:\.\d+)?)\s*(ms|µs)\s+\(budget\s+(\d+(?:\.\d+)?)\s*(ms|µs)\)/.exec(l);
    if (m) out.push({ name: m[1].trim(), value: Number(m[2]), unit: m[3], budget: Number(m[4]), over: Number(m[2]) > Number(m[4]) });
  }
  return out;
}
