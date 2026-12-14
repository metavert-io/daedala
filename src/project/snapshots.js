// Graph snapshots: what each graph was when it was cooked, so a result can be traced to the settings that made it after
// the code has changed. Written by cooks when a graph's keys differ from its last snapshot (an unchanged graph costs one
// hash and a 256-byte read per process).
//
//   .daedala/graphs/<graph>.json           the latest: { hash, graph, ts, run, source, file, engine, outputs, params?,
//                                          nodes: [{ name, op, version, inputs, settings, key (64 hex) }],
//                                          history: [{ hash, ts, run, source, nodes, added, removed,
//                                                      changed: [{ node, was, now, why: settings | version | inputs | engine,
//                                                                  settings?: [names] }] }] }   (newest first, up to 20)
//   .daedala/graphs/<graph>/<hash>.json    each version in full (the last 10), for diffs and old keys
//
// Read and written only where they stay in the project (confine.js): a folder or file that leads out is refused (readers
// throw for it; a cook skips its snapshot), and a file in graphs/ that leads out is passed over in a listing. Every path is
// named from the state folder as the caller gave it (.daedala/graphs/<graph>/<hash>.json) and resolved once: a path one
// check returned is never checked again as if a project had named it (it may have lost its .daedala on the way, and with
// it the project it must stay in). Files are read as plain files (no link at the last step, no pipe), size-bounded.
//
// hash: 16 hex of the graph's node names, keys and outputs. why 'engine': the same settings and inputs under another key,
// that is Daedala's own code (or a file a node reads, such as load's glTF) changed.
import { existsSync, lstatSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { canonical } from '../hash.js';
import { registry } from '../ops/index.js';
import { engineCodeHash } from '../graph/graph.js';
import { runContext } from './context.js';
import { DaedalaError } from '../errors.js';
import { fileIn, readPlainFile, readPlainRange, removePlainFile, statePath, statePathOrNull, stateRootOf, stillReal } from './confine.js';
import { writeFileExclusive } from '../cache/writer.js';

const HISTORY = 20, VERSIONS = 10;
// a graph's name as a file name: never '.', '..' or a dot file (graph('..', ...) would otherwise write, and prune, .daedala/)
export const safeName = n => String(n).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\./, '_').slice(0, 120) || '_';
const seen = new Map();   // latest file -> hash written or read, this process

const graphHash = (graph, keys) => {
  const h = createHash('sha256');
  for (const n of graph.nodes.values()) h.update(n.name).update('\0').update(keys.get(n.name)).update('\n');
  h.update((graph.outputs.length ? graph.outputs : graph.leaves()).join(','));
  if (graph.params?.size) h.update(JSON.stringify([...graph.params].map(([k, p]) => [k, p.value])));
  return h.digest('hex').slice(0, 16);
};

function headHash(file) {
  try { return readPlainRange(file, { bytes: 256, what: SNAP, real: true }).buf.toString('utf8').match(/"hash":"([0-9a-f]+)"/)?.[1] ?? null; } catch { return null; }
}
// a new file in a checked folder (a real path, a plain folder): named there without resolving the folder again (fileIn
// real: one swapped for a link since is refused), written by an exclusive temporary file, checked once made, and a rename
// (cache/writer.js writeFileExclusive real)
const writeAtomic = (dir, name, text) => writeFileExclusive(fileIn(dir, name, { what: SNAP, real: true }), text, { real: true });
const SNAP = 'A graph snapshot', MAX = 64 * 1024 * 1024;
const readSnap = at => JSON.parse(readPlainFile(at, { max: MAX, code: 'bad_snapshot', what: SNAP, real: true }));
// Where a file under <state>/graphs really is, checked; its boundary is the project holding the state folder as named
const snapPath = (state, segs, what = SNAP) => statePath(join(state, 'graphs', ...segs), what, { root: stateRootOf(state) });
const snapPathOrNull = (state, segs) => statePathOrNull(join(state, 'graphs', ...segs), SNAP, { root: stateRootOf(state) });
const FOLDER = 'The graph snapshots\' folder';
// a folder Daedala makes and fills (graphs/, and a graph's versions folder in it): a plain folder at its own name, never a
// link; made when it is not there
function plainFolder(dir, what) {
  let st = null;
  try { st = lstatSync(dir); } catch { /* not made yet */ }
  if (!st) { try { mkdirSync(dir); } catch (e) { if (e?.code !== 'EEXIST') throw e; } st = lstatSync(dir); }
  if (!st.isDirectory()) throw new DaedalaError('bad_snapshot', `${what} (${dir}) is not a plain folder (a link, or a file), so no graph snapshot is written in it.`, { hint: 'Delete it; the next cook makes it again.' });
  return dir;
}

// Snapshot the graph if it changed since its last snapshot. keys: the cook's Map of full keys. Returns the hash.
export function snapshotGraph(state, graph, keys, extra = {}) {
  const hash = graphHash(graph, keys), name = safeName(graph.name), file0 = join(state, 'graphs', `${name}.json`);
  if (seen.get(file0) === hash) return hash;
  // the state folder where it really is (throws when it leads out: the cook skips it; a trusted project's .daedala may be a
  // link its person made), then the graphs folder in it and this graph's versions folder in that, each a plain folder at its
  // own name, never a link (what is written in them and pruned from them is theirs, never where a link would lead: not the
  // project's own folder through `.daedala/graphs -> ..`, nor a folder of it through `graphs/<name> -> ../../keep`)
  const real = statePath(state, "The project's .daedala folder", { root: stateRootOf(state) });
  mkdirSync(real, { recursive: true });
  const gdir = plainFolder(fileIn(real, 'graphs', { what: FOLDER, real: true }), FOLDER);
  const vdir = fileIn(gdir, name, { what: FOLDER, real: true }), file = fileIn(gdir, `${name}.json`, { what: SNAP, real: true });
  let vst = null;
  try { vst = lstatSync(vdir); } catch { /* not made yet */ }
  if (vst && !vst.isDirectory()) throw new DaedalaError('bad_snapshot', `${vdir} is not a plain folder (a link, or a file), so no graph snapshot is written in it.`, { hint: 'Delete it; the next cook makes it again.' });
  if (headHash(file) === hash) { seen.set(file0, hash); return hash; }
  let prev = null;
  try { prev = readSnap(file); } catch { /* the first */ }
  const c = runContext(), engine = engineCodeHash();
  const nodes = [...graph.nodes.values()].map(n => ({ name: n.name, op: n.op, version: (graph.ops ?? registry).get(n.op)?.version ?? null, inputs: n.inputs, settings: canonical(n.settings), key: keys.get(n.name) }));
  const params = graph.params?.size ? { params: [...graph.params].map(([name, p]) => ({ name, ...p })) } : {};
  const snap = { hash, graph: graph.name, ts: new Date().toISOString(), run: c.run, source: c.source, ...(c.agent ? { agent: c.agent } : {}), file: graph.file ?? null, engine, outputs: graph.outputs.length ? graph.outputs : graph.leaves(), ...params, ...extra, nodes };
  const change = { hash, ts: snap.ts, run: c.run, source: c.source, nodes: nodes.length, ...diffNodes(prev, snap) };
  snap.history = [change, ...(prev?.history ?? [])].slice(0, HISTORY);
  plainFolder(vdir, FOLDER);
  const { history, ...version } = snap;
  writeAtomic(vdir, `${hash}.json`, JSON.stringify(version));
  writeAtomic(gdir, `${name}.json`, JSON.stringify(snap));
  // keep the last VERSIONS versions in full: the others go, each a plain file by its own name in the versions folder as
  // checked (still a plain folder with no link on its path), looked at just before (confine.js removePlainFile)
  const keep = new Set(snap.history.slice(0, VERSIONS).map(h => `${h.hash}.json`));
  if (!lstatSync(vdir).isDirectory() || !stillReal(vdir)) return hash;
  for (const e of readdirSync(vdir, { withFileTypes: true })) if (e.isFile() && e.name.endsWith('.json') && !keep.has(e.name)) removePlainFile(vdir, e.name);
  seen.set(file0, hash);
  return hash;
}

// What changed between two snapshots, node by node, and why each changed key changed.
export function diffNodes(a, b) {
  if (!a) return { added: b.nodes.map(n => n.name), removed: [], changed: [] };
  const A = new Map(a.nodes.map(n => [n.name, n])), B = new Map(b.nodes.map(n => [n.name, n]));
  const added = [...B.keys()].filter(k => !A.has(k)), removed = [...A.keys()].filter(k => !B.has(k)), changed = [];
  for (const [name, nb] of B) {
    const na = A.get(name);
    if (!na || na.key === nb.key) continue;
    const c = { node: name, was: na.key.slice(0, 16), now: nb.key.slice(0, 16) };
    const sa = na.settings ?? {}, sb = nb.settings ?? {};
    const diff = [...new Set([...Object.keys(sa), ...Object.keys(sb)])].filter(k => JSON.stringify(sa[k]) !== JSON.stringify(sb[k]));
    if (na.op !== nb.op) c.why = 'op';
    else if (diff.length) { c.why = 'settings'; c.settings = diff; }
    else if (na.version !== nb.version) c.why = 'version';
    else if (JSON.stringify(na.inputs) !== JSON.stringify(nb.inputs) || nb.inputs.some(i => A.get(i)?.key !== B.get(i)?.key)) c.why = 'inputs';
    else c.why = 'engine';
    changed.push(c);
  }
  return { added, removed, changed };
}

export function listSnapshots(state) {
  const dir = snapPath(state, [], FOLDER);
  if (!existsSync(dir)) return [];
  const out = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    const at = snapPathOrNull(state, [f]);
    if (!at) continue;
    try { const s = readSnap(at); out.push({ graph: s.graph, hash: s.hash, ts: s.ts, file: s.file, nodes: s.nodes.length, versions: s.history?.length ?? 1, source: s.source }); } catch { /* half-written */ }
  }
  return out.sort((a, b) => b.ts.localeCompare(a.ts));
}

// The latest snapshot of a graph, or one version of it (a hash or its first characters: hex, nothing else).
export function readSnapshot(state, graphName, hash) {
  if (hash && !/^[0-9a-f]{1,64}$/.test(String(hash))) return null;
  const name = safeName(graphName), file = snapPath(state, [`${name}.json`]);
  if (!existsSync(file)) return null;
  const latest = readSnap(file);
  if (!hash || latest.hash.startsWith(hash)) return latest;
  const dir = snapPath(state, [name]), f = existsSync(dir) ? readdirSync(dir).find(x => x.startsWith(hash) && x.endsWith('.json')) : null;
  return f ? { ...readSnap(snapPath(state, [name, f])), history: latest.history } : null;
}

// Which graph versions made a cache key (or a key's first characters): [{ graph, hash, ts, node, op, settings, current }].
export function findKey(state, prefix) {
  const dir = snapPath(state, [], FOLDER), out = [];
  if (!existsSync(dir) || !prefix) return out;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    const at = snapPathOrNull(state, [f]);
    if (!at) continue;
    let latest; try { latest = readSnap(at); } catch { continue; }
    const versions = [latest], g = f.slice(0, -5);
    const vdir = snapPathOrNull(state, [g]);
    if (vdir && existsSync(vdir)) for (const v of readdirSync(vdir)) if (v.endsWith('.json') && v !== `${latest.hash}.json`) { const vf = snapPathOrNull(state, [g, v]); if (!vf) continue; try { versions.push(readSnap(vf)); } catch { /* skip */ } }
    for (const s of versions) for (const n of s.nodes) if (n.key.startsWith(prefix)) out.push({ graph: s.graph, hash: s.hash, ts: s.ts, node: n.name, op: n.op, key: n.key, settings: n.settings, inputs: n.inputs, current: s === latest });
  }
  return out.sort((a, b) => b.ts.localeCompare(a.ts));
}

// Every key the graphs' latest snapshots use: what cache --prune keeps.
export function currentKeys(state) {
  const dir = snapPath(state, [], FOLDER), keys = new Set();
  if (!existsSync(dir)) return keys;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    const at = snapPathOrNull(state, [f]);
    if (!at) continue;
    try { for (const n of readSnap(at).nodes) keys.add(n.key); } catch { /* skip */ }
  }
  return keys;
}
