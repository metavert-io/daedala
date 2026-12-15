// The cache index: what each cache file is. <project>/.daedala/index.json (beside the cache folder; for a cache folder given
// elsewhere, index.json inside it):
//   { "version": 1, "entries": { "<full key>": { "graph", "node", "op", "bytes", "made" (ISO), "lastUsed" (ISO), "ms",
//     "engine" (the engine hash that cooked it) } } }
// Cooks keep it: a node cooked and stored adds its entry; a cache hit moves lastUsed on (at most every ten minutes, so a
// cached cook rarely writes). Each cook merges its changes into the file as it is on disk when it ends, so several
// processes cooking in one project lose nothing but, at worst, a lastUsed.
// `daedala cache` reports it (sizes by graph and op, the largest entries, the cap) and prunes: --older-than <time> (not used
// since), --unused (superseded: the same graph's node has been cooked since with another key), --max-size, --all. Cooks keep
// the cache under its cap (cacheCap, below; src/project/track.js).
// The cache folder and the index are used only where they stay in their project (confine.js): a cache folder or index that
// leads out of it, through a link, is neither listed, written nor pruned (a DaedalaError).
import { existsSync, lstatSync, readdirSync, statSync } from 'node:fs';
import { basename, join, dirname } from 'node:path';
import { fileIn, makeFolder, readPlainFile, removePlainFile, statePath, statePathOrNull, stateRootOf } from './confine.js';
import { writeFileExclusive } from '../cache/writer.js';

const TOUCH_EVERY = 10 * 60 * 1000;
// a cache entry's size and times, never through a link (the listing keeps plain files only; this is that file)
const lstatOf = f => { const s = lstatSync(f); if (!s.isFile()) throw new Error('not a plain file'); return s; };

// Sizes as people write them: 500M, 2G, 5GB, 1.5t, 800000 (bytes; k, m, g and t are powers of 1000). null if it is not one.
export const parseSize = t => { const m = String(t).trim().match(/^(\d+(?:\.\d+)?)\s*([kmgt]?)b?$/i); return m ? Math.round(Number(m[1]) * { '': 1, k: 1e3, m: 1e6, g: 1e9, t: 1e12 }[m[2].toLowerCase()]) : null; };
export const formatSize = b => (b >= 1e9 ? `${+(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${+(b / 1e6).toFixed(1)} MB` : `${+(b / 1e3).toFixed(1)} kB`);

// The cache's cap: after a cook that wrote to it, the least recently used entries go until it fits (nothing used in the last
// half hour). DAEDALA_CACHE_MAX (a size, or 0/off for no cap) wins over the project's daedala.json "cache": { "maxSize" },
// which wins over the default. Returns { bytes (null: no cap), from: 'env' | 'manifest' | 'default', setting, problem? }.
export const DEFAULT_CACHE_MAX = '5G';
export function cacheCap({ env = process.env, manifest = null } = {}) {
  const read = (v, from) => {
    if (v === undefined || v === null || v === '') return null;
    if (v === 0 || /^(0|off|none|no)$/i.test(String(v).trim())) return { bytes: null, from, setting: String(v) };
    const b = parseSize(v);
    return b === null ? { bytes: parseSize(DEFAULT_CACHE_MAX), from: 'default', setting: DEFAULT_CACHE_MAX, problem: `${from === 'env' ? 'DAEDALA_CACHE_MAX' : 'cache.maxSize'} is ${JSON.stringify(v)}, not a size like 5G or 500M: the default applies` } : { bytes: b, from, setting: String(v) };
  };
  return read(env.DAEDALA_CACHE_MAX, 'env') ?? read(manifest?.cache?.maxSize, 'manifest') ?? { bytes: parseSize(DEFAULT_CACHE_MAX), from: 'default', setting: DEFAULT_CACHE_MAX };
}
export const indexFileFor = (state, cacheDir) => (cacheDir.replace(/[\\/]+$/, '') === join(state, 'cache') ? join(state, 'index.json') : join(cacheDir, 'index.json'));
// the folder an index (or a cache folder) stays in, from the path as named: <project>/.daedala/..., or the cache folder a
// script named itself (its index.json is inside it)
const rootOfIndex = file => stateRootOf(dirname(file));

// (an index that leads out of its project reads as empty; so does one that is not a plain file, or is over 256 MB)
export function readIndex(file) {
  const at = statePathOrNull(file, 'The cache index', { root: rootOfIndex(file) });
  if (!at) return { version: 1, entries: {} };
  try { const j = JSON.parse(readPlainFile(at, { max: 256 * 1024 * 1024, code: 'bad_cache_index', what: 'The cache index', real: true })); return j && typeof j.entries === 'object' ? j : { version: 1, entries: {} }; } catch { return { version: 1, entries: {} }; }
}
function writeIndex(file, idx) {
  const root = rootOfIndex(file);
  const dir = makeFolder(statePath(dirname(file), 'The cache index\'s folder', { root }), { what: 'The cache index\'s folder', code: 'bad_cache_index' });
  // (in the folder statePath returned, at its own name, never followed: a link there is replaced by the rename that writes
  // it, never written through; written by an exclusive temporary file checked once made)
  writeFileExclusive(fileIn(dir, basename(file), { what: 'The cache index', real: true }), JSON.stringify(idx), { real: true });
}

// Collects one cook's changes; flush() merges them into the file.
export class IndexUpdate {
  constructor(file) { this.file = file; this.changes = new Map(); this.known = null; }
  // the index as it was when the cook began, read once (only to decide whether a hit needs its lastUsed moved)
  entry(key) { if (!this.known) this.known = readIndex(this.file).entries; return this.known[key]; }
  made(key, info) { const now = new Date().toISOString(); this.changes.set(key, { ...info, made: now, lastUsed: now }); }
  used(key, info) {
    const e = this.entry(key), now = Date.now();
    if (e && e.lastUsed && now - Date.parse(e.lastUsed) < TOUCH_EVERY) return;
    this.changes.set(key, { ...(e ?? { ...info, made: null, ms: null }), ...(e ? {} : { bytes: info.bytes ?? null }), lastUsed: new Date(now).toISOString() });
  }
  flush() {
    if (!this.changes.size) return;
    const idx = readIndex(this.file);
    for (const [k, v] of this.changes) idx.entries[k] = { ...(idx.entries[k] ?? {}), ...v };
    writeIndex(this.file, idx);
    this.changes.clear();
  }
}

// Every cache file, with what the index knows of it.
// cacheDir is given where the project names it; the files listed are in the folder it really is (checked: confine.js).
export function cacheEntries(cacheDir0, indexFile) {
  const cacheDir = statePath(cacheDir0, "The project's cache", { root: stateRootOf(cacheDir0) }), idx = readIndex(indexFile), out = [];
  let files = [];
  try { files = readdirSync(cacheDir, { withFileTypes: true }).filter(e => e.isFile()); } catch { return { entries: out, tmp: [] }; }
  const tmp = [];
  for (const f of files) {
    if (f.name.endsWith('.tmp')) { tmp.push(f.name); continue; }
    if (!f.name.endsWith('.dgeo')) continue;
    const key = f.name.slice(0, -5);
    let s; try { s = lstatOf(join(cacheDir, f.name)); } catch { continue; }
    const e = idx.entries[key];
    out.push({ key, bytes: s.size, graph: e?.graph ?? null, node: e?.node ?? null, op: e?.op ?? null, made: e?.made ?? null, lastUsed: e?.lastUsed ?? null, ms: e?.ms ?? null, ...(e?.engine ? { engine: e.engine } : {}), mtime: new Date(s.mtimeMs).toISOString(), indexed: !!e });
  }
  return { entries: out, tmp };
}

const lastTouch = e => Date.parse(e.lastUsed ?? e.made ?? e.mtime);

// Entries whose graph and node have a newer entry under another key: what an edit has made unreachable.
export function superseded(entries) {
  const newest = new Map();
  for (const e of entries) {
    if (!e.graph || !e.node) continue;
    const id = `${e.graph}\0${e.node}`, t = Date.parse(e.made ?? e.mtime), cur = newest.get(id);
    if (!cur || t > cur.t) newest.set(id, { t, key: e.key });
  }
  return new Set(entries.filter(e => e.graph && e.node && newest.get(`${e.graph}\0${e.node}`).key !== e.key).map(e => e.key));
}

export function cacheReport(cacheDir, indexFile, { top = 20 } = {}) {
  const { entries, tmp } = cacheEntries(cacheDir, indexFile);
  const group = by => {
    const m = new Map();
    for (const e of entries) { const k = e[by] ?? '(unknown)', g = m.get(k) ?? { [by]: k, entries: 0, bytes: 0 }; g.entries++; g.bytes += e.bytes; m.set(k, g); }
    return [...m.values()].sort((a, b) => b.bytes - a.bytes);
  };
  const old = superseded(entries);
  return {
    dir: cacheDir, index: indexFile, entries: entries.length, bytes: entries.reduce((a, e) => a + e.bytes, 0),
    unindexed: entries.filter(e => !e.indexed).length, superseded: { entries: old.size, bytes: entries.filter(e => old.has(e.key)).reduce((a, e) => a + e.bytes, 0) },
    tmp: tmp.length, byGraph: group('graph'), byOp: group('op'),
    largest: [...entries].sort((a, b) => b.bytes - a.bytes).slice(0, top),
  };
}

// Delete cache files. What goes:
//   before: not used since (ms epoch);
//   unused: superseded (another key has since been cooked for the same graph and node), or, where graph snapshots exist
//           (`keep`: the keys their latest versions use), in none of them;
//   stale:  { hash, birth } of the Daedala that cooks here: made by another engine (the index's engine, or, for entries
//           from before the index recorded it, written before the engine's newest change: they can never be hit again);
//   maxBytes: then the least recently used, until the cache fits;
//   all.
// Nothing written or used within keepRecent ms goes (other processes may be cooking with it), except with all. Leftover .tmp
// files older than an hour always go. Returns what went.
export function pruneCache(cacheDir0, indexFile, { before = null, unused = false, stale = null, maxBytes = null, all = false, keep = null, keepRecent = 30 * 60e3, dryRun = false } = {}) {
  // the folder it really is, checked (confine.js), before anything in it is deleted
  const cacheDir = statePath(cacheDir0, "The project's cache", { root: stateRootOf(cacheDir0) });
  statePath(indexFile, 'The cache index', { root: rootOfIndex(indexFile) });
  const { entries, tmp } = cacheEntries(cacheDir0, indexFile), old = unused ? superseded(entries) : new Set(), now = Date.now();
  const recent = e => !all && keepRecent > 0 && Math.max(Date.parse(e.mtime), e.lastUsed ? Date.parse(e.lastUsed) : 0) >= now - keepRecent;
  const isStale = e => stale && (e.engine ? e.engine !== stale.hash : Date.parse(e.mtime) < stale.birth);
  const why = e => all ? 'all' : recent(e) ? null : isStale(e) ? 'stale' : before !== null && lastTouch(e) < before ? 'old'
    : unused && (old.has(e.key) || (keep && keep.size && !keep.has(e.key))) ? 'unused' : null;
  const gone = [], left = [];
  for (const e of entries) { const w = why(e); if (w) gone.push({ ...e, why: w }); else left.push(e); }
  if (maxBytes !== null) {
    let size = left.reduce((a, e) => a + e.bytes, 0);
    for (const e of [...left].sort((a, b) => lastTouch(a) - lastTouch(b))) { if (size <= maxBytes) break; if (recent(e)) continue; gone.push({ ...e, why: 'size' }); size -= e.bytes; }
  }
  const hour = now - 3.6e6, staleTmp = tmp.filter(f => { try { return statSync(join(cacheDir, f)).mtimeMs < hour; } catch { return false; } });
  if (!dryRun) {
    // (each a plain file by its own name in the folder as checked, looked at just before it goes: confine.js removePlainFile)
    for (const e of gone) removePlainFile(cacheDir, `${e.key}.dgeo`);
    for (const f of staleTmp) removePlainFile(cacheDir, f);
    if (existsSync(indexFile)) {
      const idx = readIndex(indexFile), present = new Set(entries.map(e => e.key));
      for (const e of gone) delete idx.entries[e.key];
      for (const k of Object.keys(idx.entries)) if (!present.has(k)) delete idx.entries[k];   // files deleted by hand
      writeIndex(indexFile, idx);
    }
  }
  const by = {}; for (const e of gone) by[e.why] = (by[e.why] ?? 0) + e.bytes;
  return { removed: gone.length, bytes: gone.reduce((a, e) => a + e.bytes, 0), byReason: by, tmp: staleTmp.length, dryRun, kept: entries.length - gone.length, keptBytes: entries.reduce((a, e) => a + e.bytes, 0) - gone.reduce((a, e) => a + e.bytes, 0), entries: gone.slice(0, 200).map(e => ({ key: e.key, graph: e.graph, node: e.node, op: e.op, bytes: e.bytes, lastUsed: e.lastUsed, why: e.why })) };
}
