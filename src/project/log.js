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
// quiet.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { runBox, runContext } from './context.js';
import { statePath, statePathOrNull } from './confine.js';

export const LOG = 'log.jsonl';
const KEEP = 3;
const maxBytes = () => Number(process.env.DAEDALA_LOG_MAX) || 8 * 1024 * 1024;
export const loggingOff = () => process.env.DAEDALA_NO_LOG === '1';

class Writer {
  // box: the MCP server's root when the writer was made in one of its calls (a flush may come later, from a timer or at exit)
  constructor(dir, box) { this.dir = dir; this.box = box; this.file = join(dir, LOG); this.buf = []; this.last = performance.now(); this.broken = false; this.timer = null; }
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
    try { dir = statePath(this.dir, 'The run log\'s folder', { box: this.box }); mkdirSync(dir, { recursive: true }); file = statePath(this.file, 'The run log', { box: this.box }); } catch (e) {
      if (process.env.DAEDALA_LOG_DEBUG) process.stderr.write(`daedala: run log not written for ${this.dir}: ${e.message}\n`);
      return;
    }
    try {
      let size = 0;
      try { size = statSync(file).size; } catch { /* new */ }
      if (size && size + text.length > maxBytes()) { rotate(dir); file = statePath(this.file, 'The run log', { box: this.box }); }
      appendFileSync(file, text);
    } catch (e) {
      this.broken = true;
      if (process.env.DAEDALA_LOG_DEBUG) process.stderr.write(`daedala: run log off for ${this.dir}: ${e.message}\n`);
    }
  }
}

function rotate(dir) {
  const f = k => join(dir, k ? `log.${k}.jsonl` : LOG);
  rmSync(f(KEEP), { force: true });
  for (let k = KEEP - 1; k >= 0; k--) if (existsSync(f(k))) renameSync(f(k), f(k + 1));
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
  statePath(dir, 'The run log\'s folder');
  const files = [];
  for (let k = KEEP; k >= 1; k--) files.push(join(dir, `log.${k}.jsonl`));
  files.push(join(dir, LOG));
  let events = [];
  for (const f0 of files) {
    if (!existsSync(f0)) continue;
    const f = statePath(f0, 'The run log');
    if (since !== null) { try { if (statSync(f).mtimeMs < since) continue; } catch { continue; } }
    events.push(...parseLines(readFileSync(f, 'utf8')));
  }
  events = events.filter(e => (since === null || Date.parse(e.ts) >= since) && (!run || e.run === run) && (!source || e.source === source)
    && (!type || e.type === type || e.type?.startsWith(type + '.')) && (!graph || e.graph === graph));
  return limit ? events.slice(-limit) : events;
}

// The last events of the current log file only (its last `bytes`): cheap enough for a project summary.
export function tailLog(dir, { bytes = 262144 } = {}) {
  const file = statePathOrNull(join(dir, LOG), 'The run log');
  if (!file) return [];
  let fd;
  try {
    const size = statSync(file).size, start = Math.max(0, size - bytes), buf = Buffer.alloc(size - start);
    fd = openSync(file, 'r'); readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString('utf8');
    return parseLines(start ? text.slice(text.indexOf('\n') + 1) : text);
  } catch { return []; } finally { if (fd !== undefined) closeSync(fd); }
}

// New events as they are appended (polling; survives rotation). Calls onEvent for each; returns a stop function.
export function followLog(dir, onEvent, { every = 250, filter = () => true } = {}) {
  const file = join(dir, LOG);
  let pos = 0, rest = '';
  try { const at = statePathOrNull(file, 'The run log'); if (at) pos = statSync(at).size; } catch { /* not yet */ }
  const tick = () => {
    let size;
    // only a log that stays in its project (confine.js), checked every time
    const at = statePathOrNull(file, 'The run log');
    if (!at) return;
    try { size = statSync(at).size; } catch { return; }
    if (size < pos) pos = 0;   // rotated: the new file starts over
    if (size === pos) return;
    const buf = Buffer.alloc(size - pos);
    // the file may be rotated between the stat and the open: try again next tick (a follower never throws)
    try { const fd = openSync(at, 'r'); try { readSync(fd, buf, 0, buf.length, pos); } finally { closeSync(fd); } } catch { return; }
    pos = size;
    const text = rest + buf.toString('utf8'), cut = text.lastIndexOf('\n');
    rest = text.slice(cut + 1);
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
