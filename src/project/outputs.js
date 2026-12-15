// Output provenance: which graph nodes made each file a project writes for its page. <project>/.daedala/outputs.json:
//   { "version": 1, "files": { "<path from the project root>": { "graph", "nodes": [{ "node", "key" (64 hex) }], "ts", "run",
//     "source", "agent"?, "bytes", "mtime" (ms), "sha256"? } } }
// Bake scripts call recordOutput(file, from) for the files they write; the export, cache and liquid (cache setting) ops
// record theirs on their own. `daedala outputs` lists them and says which are missing or changed since; with a cache key
// in hand, `daedala history --key` gives the settings that made it.
import { createHash } from 'node:crypto';
import { closeSync, existsSync, readSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { findProjectRoot } from './manifest.js';
import { runContext } from './context.js';
import { logEvent } from './log.js';
import { expandGlobs } from './glob.js';
import { fileIn, makeFolder, openPlainFile, readPlainFile, realish, statePath, stateRootOf } from './confine.js';
import { writeFileExclusive } from '../cache/writer.js';

const FILE = 'outputs.json';
export const outputsFile = state => join(state, FILE);
// outputs.json, read and written only where it stays in its project (confine.js: a DaedalaError otherwise)
// (a plain file only, at most 64 MB: one that is not reads as empty)
export function readOutputs(state) {
  const f = statePath(outputsFile(state), 'The outputs record', { root: stateRootOf(state) });
  try { const j = JSON.parse(readPlainFile(f, { max: 64 * 1024 * 1024, code: 'bad_outputs', what: 'The outputs record', real: true })); return j && typeof j.files === 'object' ? j : { version: 1, files: {} }; } catch { return { version: 1, files: {} }; }
}
function writeOutputs(state, changes) {
  const o = readOutputs(state), root = stateRootOf(state);
  Object.assign(o.files, changes);
  const dir = makeFolder(statePath(state, "The project's .daedala folder", { root }), { what: "The project's .daedala folder", code: 'bad_outputs' });
  // (in the folder statePath returned, at its own name, never followed: a link there is replaced, never written through)
  writeFileExclusive(fileIn(dir, FILE, { what: 'The outputs record', real: true }), JSON.stringify(o, null, 1), { real: true });
}

// The sha256 of a file the caller found inside its project: where it really is (links followed once, confine.js realish),
// that path opened as it is (a plain file only, opened without waiting: a pipe or a device is refused, never read
// forever) and still that file once open (real: no link swapped onto its path since).
export function sha256File(file) {
  const { fd } = openPlainFile(realish(file), { code: 'bad_output', what: 'An output file', real: true });
  try {
    const h = createHash('sha256'), buf = Buffer.allocUnsafe(1 << 22);
    let n; while ((n = readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
    return h.digest('hex');
  } finally { closeSync(fd); }
}

// what `from` names: [{ graph, node, key }]
function sources(from) {
  const out = [], keyOf = (g, name) => (g.lastKeys ?? (g.lastKeys = g.keys())).get(name) ?? null;
  const add = x => {
    if (x == null) return;
    if (Array.isArray(x)) return x.forEach(add);
    if (typeof x === 'string') return out.push({ graph: null, node: null, key: x });
    if (x.graph && typeof x.name === 'string' && typeof x.graph.keys === 'function') return out.push({ graph: x.graph, node: x.name, key: keyOf(x.graph, x.name) });   // a node reference
    if (typeof x.keys === 'function' && x.nodes instanceof Map) { const g = x; for (const n of g.outputs.length ? g.outputs : g.leaves()) out.push({ graph: g, node: n, key: keyOf(g, n) }); return; }   // a graph: its outputs
    if (x.graph && (x.nodes || x.node)) { for (const n of [x.node, ...(x.nodes ?? [])].filter(Boolean)) out.push({ graph: x.graph, node: String(n), key: keyOf(x.graph, String(n)) }); return; }
  };
  add(from);
  return out;
}

// Where a file's record goes: the project holding the file, else the project of the graph that made it.
function stateFor(file, srcs) {
  const root = findProjectRoot(dirname(file)) ?? srcs.map(s => s.graph?.file && findProjectRoot(dirname(s.graph.file))).find(Boolean) ?? srcs.map(s => s.graph?.lastState).find(Boolean)?.replace(/[\\/]\.daedala$/, '') ?? null;
  return root ? { root, state: join(root, '.daedala') } : null;
}

// Record that `file` was made from `from`: a node reference (g.box(...)'s return), a list of them, a graph (its outputs),
// { graph, nodes: ['a', 'b'] } or { graph, node }, or cache keys. Hashes the file unless { hash: false }. Never throws:
// returns the record, or null when the file is outside any project.
export function recordOutput(file, from, { hash = true, note } = {}) {
  try {
    const abs = resolve(file), srcs = sources(from), loc = stateFor(abs, srcs);
    if (!loc || !existsSync(abs)) return null;
    const rel = relative(loc.root, abs).split(sep).join('/'), s = statSync(abs), c = runContext();
    if (rel.startsWith('../') || isAbsolute(rel)) return null;
    const graphs = [...new Set(srcs.map(x => x.graph?.name).filter(Boolean))];
    const rec = { graph: graphs.length === 1 ? graphs[0] : graphs.length ? graphs : null, nodes: srcs.map(x => ({ node: x.node, key: x.key, ...(graphs.length > 1 && x.graph ? { graph: x.graph.name } : {}) })), ts: new Date().toISOString(), run: c.run, source: c.source, ...(c.agent ? { agent: c.agent } : {}), bytes: s.isFile() ? s.size : null, mtime: s.mtimeMs, ...(hash && s.isFile() ? { sha256: sha256File(abs) } : {}), ...(note ? { note } : {}) };
    writeOutputs(loc.state, { [rel]: rec });
    logEvent(loc.state, { type: 'output', file: rel, graph: rec.graph, nodes: rec.nodes.map(n => ({ node: n.node, key: n.key?.slice(0, 16) })), bytes: rec.bytes, ...(rec.sha256 ? { sha256: rec.sha256 } : {}) });
    return { file: rel, ...rec };
  } catch { return null; }
}

// Records made inside a cook (ops writing files), written together when the cook ends.
export function recordOpOutputs(state, root, list) {
  if (!list.length) return;
  const c = runContext(), changes = {};
  for (const { file, graph, node, key } of list) {
    try {
      const abs = resolve(file), r = findProjectRoot(dirname(abs)) ?? root;
      if (!r || !existsSync(abs)) continue;
      const st = r === root ? state : join(r, '.daedala'), rel = relative(r, abs).split(sep).join('/'), s = statSync(abs);
      if (rel.startsWith('../') || isAbsolute(rel)) continue;   // outside the project
      const rec = { graph, nodes: [{ node, key }], ts: new Date().toISOString(), run: c.run, source: c.source, ...(c.agent ? { agent: c.agent } : {}), bytes: s.isFile() ? s.size : null, mtime: s.mtimeMs, ...(s.isFile() && s.size < 256e6 ? { sha256: sha256File(abs) } : {}) };
      (changes[st] ??= {})[rel] = rec;
      logEvent(st, { type: 'output', file: rel, graph, nodes: [{ node, key: key.slice(0, 16) }], bytes: rec.bytes });
    } catch { /* never break a cook */ }
  }
  for (const [st, ch] of Object.entries(changes)) { try { writeOutputs(st, ch); } catch { /* never break a cook */ } }
}

// where a recorded file really is when that is inside the project (realish: links followed, each name as the file
// system holds it), else null; a name that is not a plain relative one is null too
function inProject(rel, abs, realRoot) {
  if (typeof rel !== 'string' || !rel || isAbsolute(rel) || /^[A-Za-z]:/.test(rel) || rel.split(/[\\/]/).includes('..')) return null;
  let real;
  try { real = realish(abs); } catch { return null; }   // (a loop of links)
  return real.startsWith(realRoot + sep) ? real : null;
}

// Every recorded output with its state now: ok, changed (written again since, by something that did not record it), missing.
// verify: hash the files again (slow for big outputs) and call a changed hash 'modified'. globs: the manifest's outputs,
// to list the files nothing has recorded.
export function listOutputs(root, { verify = false, globs = [] } = {}) {
  const o = readOutputs(join(root, '.daedala')), files = [];
  const realRoot = (() => { try { return realish(root); } catch { return resolve(root); } })();
  for (const [rel, r] of Object.entries(o.files)) {
    // a recorded file is looked at only inside the project, links followed: outputs.json comes with the project, and a
    // name like ../../.ssh/id_rsa must not have Daedala say whether that file is there, or what it hashes to
    const abs = resolve(root, rel), real = inProject(rel, abs, realRoot);
    if (!real) { files.push({ file: rel, status: 'outside', ...r }); continue; }
    let status = 'ok', s = null;
    try { s = statSync(real); } catch { status = 'missing'; }
    if (s && (s.mtimeMs !== r.mtime || (r.bytes !== null && s.size !== r.bytes))) status = 'changed';
    if (s && verify && r.sha256 && s.isFile()) { try { status = sha256File(real) === r.sha256 ? 'ok' : 'modified'; } catch { status = 'changed'; } }
    files.push({ file: rel, status, ...r });
  }
  files.sort((a, b) => a.file.localeCompare(b.file));
  const recorded = new Set(files.map(f => f.file));
  const unrecorded = globs.length ? expandGlobs(root, globs).files.filter(f => !recorded.has(f)) : [];
  return { files, unrecorded };
}
