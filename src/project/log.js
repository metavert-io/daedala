// The run log: <project>/.daedala/log.jsonl, one JSON event per line, appended by every cook, bake and output record.
//
// Every event has: ts (ISO time), type, run, source (cli | mcp | script | console), pid, and agent and command when known.
// Types:
//   cook.start  graph, file, targets, force, nodes (how many it will evaluate), cook (an id within the run)
//   node        graph, cook, node, op, key (16 hex), cached (false | 'memory' | 'disk'), ms, points, prims, bytes (its cache
//               file's size), rss (process memory after it, bytes), peak (the process's peak memory so far), peakUp (how
//               much this node raised that peak), gpuErrors (GPU errors reported while it ran)
//   assert      graph, cook, node, ok, known, checks: [{ expect, ok }], values
//   cook.end    graph, cook, ok, ms, cooked, cached, asserts: { passed, failed, known }, error: { code, message, node, op, hint }
//   bake.start  project, bake, run_cmd
//   bake.end    project, bake, ok, exit, ms, outputs: { count, bytes, written }
//   output      file (relative to the project), graph, nodes: [{ node, key }], bytes, sha256
//
// Cheap by design: events are buffered and appended in one write when a cook ends, when a quarter second has passed since
// the last write, or when the process exits. When the file passes DAEDALA_LOG_MAX bytes (default 8 MB) it is rotated to
// log.1.jsonl (then .2, .3; older ones are dropped). A logging failure never breaks a cook: the writer goes quiet instead.
// DAEDALA_NO_LOG=1 turns logging off. The log is read and written only where it stays in its project (a link that leads out
// of an untrusted project, or out of an MCP server's root, is never followed: confine.js); a writer refused there goes
// quiet. Log files are read as plain files (never a link at the last step, never waiting on a pipe), size-bounded.
import { existsSync, lstatSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { runBox, runContext } from './context.js';
import { appendPlainFile, fileIn, makeFolder, readPlainFile, readPlainRange, removePlainFile, renamePlainFile, statePath, statePathOrNull, stateRootOf } from './confine.js';
import { DaedalaError } from '../errors.js';

export const LOG = 'log.jsonl';
const KEEP = 3;
const maxBytes = () => Number(process.env.DAEDALA_LOG_MAX) || 8 * 1024 * 1024;
// the most of one log file a reader takes in (a file is rotated at maxBytes; one far bigger is not a log Daedala wrote)
const readMax = () => Math.max(4 * maxBytes(), 64 * 1024 * 1024);
const LOGFILE = 'The run log';
export const loggingOff = () => process.env.DAEDALA_NO_LOG === '1';

class Writer {
  // box: the MCP server's root when the writer was made in one of its calls (a flush may come later, from a timer or at exit)
  constructor(dir, box) { this.dir = dir; this.box = box; this.root = stateRootOf(dir); this.file = join(dir, LOG); this.buf = []; this.last = performance.now(); this.broken = false; this.timer = null; }
  push(line) {
    if (this.broken) return;
    this.buf.push(line);
    if (performance.now() - this.last > 250) this.flush();
    else if (!this.timer) { this.timer = setTimeout(() => this.flush(), 250); this.timer.unref?.(); }
  }
  flush() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.last = performance.now();
    if (!this.buf.length || this.broken) return;
    const text = this.buf.join('');
    this.buf = [];
    // where the folder and the file really are, checked every write (a link can appear between two); refused, the events
    // are dropped (the log is a record, never part of a cook)
    let dir, file;
    const opts = { box: this.box, root: this.root };
    const boxed = this.box !== undefined ? { box: this.box } : {};
    try { dir = makeFolder(statePath(this.dir, 'The run log\'s folder', opts), { what: 'The run log\'s folder', code: 'bad_log' }); file = fileIn(dir, LOG, { what: LOGFILE, real: true, ...boxed }); } catch (e) {
      if (process.env.DAEDALA_LOG_DEBUG) process.stderr.write(`daedala: run log not written for ${this.dir}: ${e.message}\n`);
      return;
    }
    try {
      // (its size as the file at its own name: a link there is never measured, nor rotated; appendPlainFile refuses it)
      let size = 0;
      try { const st = lstatSync(file); if (st.isFile()) size = st.size; } catch { /* new */ }
      if (size && size + text.length > maxBytes()) { rotate(dir); file = fileIn(dir, LOG, { what: LOGFILE, real: true, ...boxed }); }
      // in the folder statePath put it in, at its own name (fileIn: a link there is never followed, O_NOFOLLOW refuses it),
      // never into a pipe, nor once a link came onto its folders: appendPlainFile real
      appendPlainFile(file, text, { code: 'bad_log', what: LOGFILE, real: true });
    } catch (e) {
      this.broken = true;
      if (process.env.DAEDALA_LOG_DEBUG) process.stderr.write(`daedala: run log off for ${this.dir}: ${e.message}\n`);
    }
  }
}

// (dir: the real folder statePath returned. The log's files are plain files at their own names in it: each is looked at
// just before it is removed or renamed, and the folder checked again then (confine.js removePlainFile, renamePlainFile); a
// link or anything else at one of their names stops the rotation (the writer goes quiet), and nothing is moved or removed
// wherever a link leads)
function rotate(dir) {
  const f = k => (k ? `log.${k}.jsonl` : LOG), what = LOGFILE;
  const kind = k => { try { return lstatSync(join(dir, f(k))).isFile() ? 'file' : 'other'; } catch { return 'none'; } };
  // (all of them looked at first: one that is not a plain file stops the rotation before anything is removed or moved)
  const odd = Array.from({ length: KEEP + 1 }, (_, k) => k).find(k => kind(k) === 'other');
  if (odd !== undefined) throw new DaedalaError('bad_log', `${what}: ${join(dir, f(odd))} is not a plain file (a link, or a folder), so the log is not rotated.`, { hint: 'Delete it; Daedala makes it again.', details: { why: 'not a plain file' } });
  if (kind(KEEP) === 'file' && !removePlainFile(dir, f(KEEP))) throw new DaedalaError('bad_log', `${what}: ${join(dir, f(KEEP))} could not be removed in its checked folder, so the log is not rotated.`, { details: { why: 'moved' } });
  for (let k = KEEP - 1; k >= 0; k--) if (kind(k) === 'file') renamePlainFile(dir, f(k), f(k + 1), { code: 'bad_log', what });
}

const writers = new Map();   // dir + box -> Writer
let exitHooked = false;
export function flushLogs() { for (const w of writers.values()) w.flush(); }

// Append one event to the log in `dir` (a .daedala folder). The run context's fields are filled in.
export function logEvent(dir, event) {
  if (loggingOff() || !dir) return;
  try {
    const box = runBox(), id = `${box ?? ''}\0${dir}`;
    let w = writers.get(id);
    if (!w) {
      w = new Writer(dir, box); writers.set(id, w);
      if (!exitHooked) { exitHooked = true; process.on('exit', flushLogs); }
    }
    const c = runContext();
    const e = { ts: new Date().toISOString(), type: event.type, run: c.run, source: c.source, pid: process.pid, ...(c.agent ? { agent: c.agent } : {}), ...(c.command ? { command: c.command } : {}), ...event };
    w.push(JSON.stringify(e) + '\n');
  } catch { /* never break the caller */ }
}

export function flushLog(dir) { for (const w of writers.values()) if (w.dir === dir) w.flush(); }

// ------------------------------------------------------------------ reading
// '90s', '10m', '2h', '3d', '1w' ago, or an ISO time; null when it cannot be read
export function parseSince(s, now = Date.now()) {
  if (s === undefined || s === null || s === '') return null;
  const m = String(s).match(/^(\d+(?:\.\d+)?)\s*(s|m|h|d|w)$/);
  if (m) return now - Number(m[1]) * { s: 1e3, m: 6e4, h: 3.6e6, d: 8.64e7, w: 6.048e8 }[m[2]];
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

const parseLines = text => {
  const out = [];
  for (const line of text.split('\n')) { if (!line) continue; try { out.push(JSON.parse(line)); } catch { /* a line cut by a crash */ } }
  return out;
};

// Events oldest first, from the rotated files too. Filters: since (ms epoch), run, source, type (prefix: 'cook' matches
// cook.start and cook.end), graph. limit keeps the newest that many.
// The folder and each file are read only where they stay in the project (confine.js): a DaedalaError otherwise.
export function readLog(dir, { since = null, run, source, type, graph, limit } = {}) {
  const root = stateRootOf(dir);
  statePath(dir, 'The run log\'s folder', { root });
  const files = [];
  for (let k = KEEP; k >= 1; k--) files.push(join(dir, `log.${k}.jsonl`));
  files.push(join(dir, LOG));
  let events = [];
  for (const f0 of files) {
    if (!existsSync(f0)) continue;
    const f = statePath(f0, LOGFILE, { root });
    if (since !== null) { try { if (statSync(f).mtimeMs < since) continue; } catch { continue; } }
    events.push(...parseLines(readPlainFile(f, { max: readMax(), code: 'bad_log', what: LOGFILE, real: true })));
  }
  events = events.filter(e => (since === null || Date.parse(e.ts) >= since) && (!run || e.run === run) && (!source || e.source === source)
    && (!type || e.type === type || e.type?.startsWith(type + '.')) && (!graph || e.graph === graph));
  return limit ? events.slice(-limit) : events;
}

// The last events of the current log file only (its last `bytes`): cheap enough for a project summary.
export function tailLog(dir, { bytes = 262144 } = {}) {
  const file = statePathOrNull(join(dir, LOG), LOGFILE, { root: stateRootOf(dir) });
  if (!file) return [];
  try {
    const { buf, start } = readPlainRange(file, { bytes, start: 'tail', code: 'bad_log', what: LOGFILE, real: true }), text = buf.toString('utf8');
    return parseLines(start ? text.slice(text.indexOf('\n') + 1) : text);
  } catch { return []; }
}

// New events as they are appended (polling; survives rotation). Calls onEvent for each; returns a stop function.
export function followLog(dir, onEvent, { every = 250, filter = () => true } = {}) {
  const file = join(dir, LOG), root = stateRootOf(dir);
  let pos = 0, rest = '';
  try { const at = statePathOrNull(file, LOGFILE, { root }); if (at) pos = statSync(at).size; } catch { /* not yet */ }
  const tick = () => {
    let size;
    // only a log that stays in its project (confine.js), checked every time
    const at = statePathOrNull(file, LOGFILE, { root });
    if (!at) return;
    try { size = statSync(at).size; } catch { return; }
    if (size < pos) pos = 0;   // rotated: the new file starts over
    if (size === pos) return;
    // the file may be rotated between the stat and the open: try again next tick (a follower never throws); a plain file
    // only, and at most what a log file may be in one step
    let buf;
    try { ({ buf } = readPlainRange(at, { bytes: Math.min(size - pos, readMax()), start: pos, code: 'bad_log', what: LOGFILE, real: true })); } catch { return; }
    pos += buf.length;
    const text = rest + buf.toString('utf8'), cut = text.lastIndexOf('\n');
    rest = text.slice(cut + 1);
    if (rest.length > 1 << 20) rest = '';   // a line no event is that long
    for (const e of parseLines(text.slice(0, cut + 1))) if (filter(e)) onEvent(e);
  };
  const t = setInterval(tick, every);
  return () => clearInterval(t);
}

// One line of text per event, for `daedala log`.
export function formatEvent(e) {
  const t = e.ts.replace('T', ' ').slice(0, 19), who = `${e.source}${e.agent ? `/${e.agent}` : ''}`.padEnd(16), mb = b => (b / 1e6).toFixed(1) + ' MB';
  const head = `${t}  ${who} ${e.run.slice(-6)}`;
  switch (e.type) {
    case 'cook.start': return `${head}  cook ${e.graph}: ${e.nodes} nodes${e.targets?.length ? ` for ${e.targets.slice(0, 4).join(', ')}${e.targets.length > 4 ? ', ...' : ''}` : ''}${e.force ? ' (forced)' : ''}`;
    case 'node': return `${head}    ${e.cached ? `cached(${e.cached})` : 'cooked'} ${e.node} (${e.op}) ${e.ms} ms, ${e.points} points, ${e.prims} prims${e.bytes ? `, ${mb(e.bytes)}` : ''}${e.peakUp ? `, peak +${mb(e.peakUp)}` : ''}${e.gpuErrors ? `, ${e.gpuErrors} GPU errors` : ''}`;
    case 'assert': return `${head}    ${e.ok ? 'pass' : e.known ? 'known' : 'FAIL'} ${e.node}${e.checks ? `: ${e.checks.map(c => `${c.ok ? '' : 'x '}${c.expect}`).join('; ')}` : ''}`;
    case 'cook.end': return `${head}  ${e.ok ? 'done' : 'FAILED'} ${e.graph}: ${e.cooked} cooked, ${e.cached} cached, ${e.ms} ms${e.error ? `  ${e.error.code}${e.error.node ? ` in '${e.error.node}'` : ''}: ${e.error.message}${e.error.hint ? ` (hint: ${e.error.hint})` : ''}` : ''}`;
    case 'bake.start': return `${head}  bake ${e.bake}: ${e.run_cmd}`;
    case 'bake.end': return `${head}  bake ${e.bake} ${e.ok ? 'done' : `FAILED (exit ${e.exit})`} in ${(e.ms / 1000).toFixed(1)} s: ${e.outputs?.written ?? 0} files written, ${mb(e.outputs?.bytes ?? 0)} in its outputs`;
    case 'output': return `${head}  wrote ${e.file}${e.bytes !== undefined ? ` (${mb(e.bytes)})` : ''} from ${e.graph ?? '?'}: ${(e.nodes ?? []).map(n => n.node).join(', ')}`;
    default: return `${head}  ${e.type} ${JSON.stringify(Object.fromEntries(Object.entries(e).filter(([k]) => !['ts', 'type', 'run', 'source', 'pid', 'agent', 'command'].includes(k))))}`;
  }
}
