// Jobs: commands the console runs in a process of their own (cooks, bakes, tests, renders, plugin fetches), so they never
// block the server, stream their progress and can be cancelled.
//
// A job runs `node <daedala>/bin/daedala.js <argv> --json` (the project's own Daedala, or this one) with
// DAEDALA_SOURCE=console, in its own process group. Its progress comes from the project's run log: every event the job's
// process writes (by pid), and every event of the runs it started (a bake's script cooks under the bake's run id). Its
// stdout's last line is the command's JSON, exactly as the CLI prints it; stderr lines are passed on as output.
// Cancelling kills the whole group (a bake's script too) and logs a 'cancel' event.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { followLog, logEvent, flushLog } from '../project/log.js';
import { shellSpawn } from '../project/bake.js';
import { withRunContext, newRunId } from '../project/context.js';

// the markers detectAgent() reads: a job started from the console is a person's action, not the agent that started the server
export const AGENT_MARKERS = ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED', 'CODEX_HOME', 'GEMINI_CLI', 'CURSOR_TRACE_ID', 'DAEDALA_AGENT', 'DAEDALA_RUN', 'DAEDALA_COMMAND', 'DAEDALA_SOURCE'];
export function childEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of AGENT_MARKERS) delete env[k];
  return { ...env, DAEDALA_SOURCE: 'console', ...extra };
}

const MAX_EVENTS = 3000, MAX_OUTPUT = 400, KEEP_JOBS = 200;
let seq = 0;

export class Jobs {
  constructor({ concurrency = 2, log = () => {} } = {}) {
    this.concurrency = concurrency; this.list = []; this.byId = new Map(); this.log = log;
  }

  // Start a job. spec: { argv, cwd, root (project folder, for its log), copy: { dir }, label, kind }
  start(spec) {
    const id = `j${Date.now().toString(36)}${(++seq).toString(36)}`;
    const job = {
      id, argv: spec.argv, cwd: spec.cwd ?? spec.root ?? null, root: spec.root ?? null, copy: spec.copy, label: spec.label ?? spec.argv.join(' '), kind: spec.kind ?? 'run',
      state: 'queued', created: new Date().toISOString(), started: null, ended: null, code: null, result: null, pid: null,
      runs: new Set(), events: [], outputTail: [], listeners: new Set(), progress: { cooks: 0, nodes: 0, done: 0, cached: 0, failed: 0, graph: null, node: null },
      exec: spec.exec ?? null, post: spec.post ?? null,
    };
    job.done = new Promise(res => { job.resolve = res; });
    this.list.push(job); this.byId.set(id, job);
    if (this.list.length > KEEP_JOBS) { const old = this.list.findIndex(j => !['queued', 'running'].includes(j.state)); if (old >= 0) this.byId.delete(this.list.splice(old, 1)[0].id); }
    this.emit(job, { type: 'state', state: 'queued' });
    this.pump();
    return job;
  }

  get(id) { return this.byId.get(id) ?? null; }
  running() { return this.list.filter(j => j.state === 'running' || j.state === 'queued'); }

  pump() {
    const active = this.list.filter(j => j.state === 'running').length;
    const next = this.list.find(j => j.state === 'queued');
    if (next && active < this.concurrency) { this.launch(next); this.pump(); }
  }

  emit(job, ev) {
    const e = { seq: job.events.length ? job.events[job.events.length - 1].seq + 1 : 1, t: Date.now(), ...ev };
    job.events.push(e);
    if (job.events.length > MAX_EVENTS) job.events.splice(1, job.events.length - MAX_EVENTS);   // keep the first (queued)
    for (const fn of job.listeners) { try { fn(e); } catch { /* a closed stream */ } }
  }

  // Replay what happened so far, then live events until it ends. Returns an unsubscribe function.
  subscribe(job, fn, { after = 0 } = {}) {
    for (const e of job.events) if (e.seq > after) fn(e);
    if (['done', 'failed', 'cancelled'].includes(job.state)) return () => {};
    job.listeners.add(fn);
    return () => job.listeners.delete(fn);
  }

  launch(job) {
    job.state = 'running'; job.started = new Date().toISOString();
    const t0 = Date.now();
    // the project's own command line (its manifest's "cli", given the job's words as arguments the shell never parses:
    // shellSpawn), else the Daedala it cooks with
    const words = [...job.argv.filter(a => a !== '--json'), '--json'];
    let exec = job.exec;
    if (!exec && job.copy?.cli) {
      try { const sh = shellSpawn(job.copy.cli, words, { label: 'daedala-cli', what: 'The project\'s "cli" command line' }); exec = { cmd: sh.file, args: sh.args, shell: sh.shell, inRoot: true }; } catch (e) {
        return this.finish(job, { code: 2, result: { ok: false, error: typeof e?.toJSON === 'function' ? e.toJSON() : { code: 'spawn_failed', message: String(e?.message ?? e) } } }, t0);
      }
    }
    exec ??= { cmd: process.execPath, args: [join(job.copy.dir, 'bin', 'daedala.js'), ...words] };
    let child;
    // follow the project's log from now on, before the process can write to it
    let stopLog = () => {};
    if (job.root) {
      stopLog = followLog(join(job.root, '.daedala'), e => this.onLogEvent(job, e), { every: 200, filter: e => (job.pid && e.pid === job.pid) || job.runs.has(e.run) });
    }
    // stdout goes to a file, not a pipe: an older Daedala exits as soon as it has printed, which cuts a long answer
    // short on a pipe; a file is written as it goes. The file is new (never one someone else made: 'wx'), with a random
    // name, in a folder of its own only this user can enter (mkdtemp: 0700), removed with it afterwards.
    let outDir = null, outFile = null, outFd;
    const dropOut = () => { try { if (outDir) rmSync(outDir, { recursive: true, force: true }); } catch { /* gone */ } };
    try {
      outDir = mkdtempSync(join(tmpdir(), 'daedala-job-'));
      outFile = join(outDir, `${randomBytes(12).toString('hex')}.out`);
      outFd = openSync(outFile, 'wx', 0o600);
      child = spawn(exec.cmd, exec.args, { cwd: (exec.shell || exec.inRoot ? job.root : null) ?? job.cwd ?? undefined, env: childEnv(exec.env), detached: process.platform !== 'win32', stdio: ['ignore', outFd, 'pipe'], shell: !!exec.shell });
    } catch (e) {
      stopLog();
      try { if (outFd !== undefined) closeSync(outFd); } catch { /* closed */ }
      dropOut();
      return this.finish(job, { code: 127, result: { ok: false, error: { code: 'spawn_failed', message: String(e?.message ?? e) } } }, t0);
    } finally { try { if (outFd !== undefined) closeSync(outFd); } catch { /* closed */ } }
    job.child = child; job.pid = child.pid;
    this.emit(job, { type: 'state', state: 'running', pid: child.pid });
    let errRest = '';
    child.stderr.on('data', d => {
      const text = errRest + d, lines = text.split('\n');
      errRest = lines.pop();
      for (const line of lines) this.output(job, line);
    });
    child.on('error', e => { job.spawnError = String(e?.message ?? e); });
    child.on('close', code => {
      if (errRest) this.output(job, errRest);
      // the log is flushed when the process exits: give the follower one more look
      setTimeout(() => {
        stopLog();
        let result = null, stdout = '';
        try { stdout = readFileSync(outFile, 'utf8'); } catch { /* none */ }
        dropOut();
        const lines = stdout.trim().split('\n').filter(Boolean);
        for (let i = lines.length - 1; i >= 0 && !result; i--) { try { const j = JSON.parse(lines[i]); if (j && typeof j === 'object' && 'ok' in j) result = j; } catch { /* not the JSON line */ } }
        if (!result && job.exec) result = { ok: code === 0, output: lines.slice(-200) };
        if (!result) result = { ok: false, error: { code: job.cancelled ? 'cancelled' : 'no_result', message: job.cancelled ? 'Cancelled.' : job.spawnError ?? `The command exited with ${code} and printed no result.`, ...(job.outputTail.length ? { details: { stderr: job.outputTail.slice(-20).join('\n') } } : {}) } };
        this.finish(job, { code: code ?? 1, result }, t0);
      }, job.root ? 450 : 0);
    });
  }

  output(job, line) {
    if (!line) return;
    job.outputTail.push(line);
    if (job.outputTail.length > MAX_OUTPUT) job.outputTail.splice(0, job.outputTail.length - MAX_OUTPUT);
    this.emit(job, { type: 'output', line: line.slice(0, 2000) });
  }

  onLogEvent(job, e) {
    if (e.pid === job.pid && e.run) job.runs.add(e.run);
    if (!job.run && e.run) job.run = e.run;
    const p = job.progress;
    if (e.type === 'cook.start') { p.cooks++; p.nodes += e.nodes ?? 0; p.graph = e.graph; }
    else if (e.type === 'node') { p.done++; if (e.cached) p.cached++; p.node = e.node; p.graph = e.graph; }
    else if (e.type === 'cook.end' && !e.ok) p.failed++;
    this.emit(job, { type: 'log', event: e, progress: { ...p } });
  }

  finish(job, { code, result }, t0) {
    if (['done', 'failed', 'cancelled'].includes(job.state)) return;
    job.code = code; job.result = result; job.ended = new Date().toISOString(); job.ms = Date.now() - t0;
    job.state = job.cancelled ? 'cancelled' : code === 0 && result?.ok !== false ? 'done' : 'failed';
    if (job.post) { try { job.post(job); } catch { /* a summary, not the result */ } }
    this.emit(job, { type: 'result', code, result, ms: job.ms });
    this.emit(job, { type: 'state', state: job.state });
    job.listeners.clear();
    job.child = null;
    job.resolve(job);
    this.pump();
  }

  // Cancel a job: a queued one never starts; a running one's process group is stopped (SIGTERM, then SIGKILL).
  cancel(job) {
    if (['done', 'failed', 'cancelled'].includes(job.state)) return false;
    job.cancelled = true;
    if (job.state === 'queued') { this.finish(job, { code: 130, result: { ok: false, error: { code: 'cancelled', message: 'Cancelled before it started.' } } }, Date.now()); return true; }
    const kill = sig => { try { process.kill(process.platform === 'win32' ? job.pid : -job.pid, sig); } catch { try { job.child?.kill(sig); } catch { /* gone */ } } };
    kill('SIGTERM');
    const t = setTimeout(() => { if (job.state === 'running') kill('SIGKILL'); }, 3000);
    t.unref?.();
    if (job.root) {
      const state = join(job.root, '.daedala');
      try { withRunContext({ source: 'console', run: job.run ?? newRunId(), command: job.argv[0] ?? null }, () => logEvent(state, { type: 'cancel', job: job.id, argv: job.argv.filter(a => a !== '--json'), jobPid: job.pid })); flushLog(state); } catch { /* the log is a record */ }
    }
    this.emit(job, { type: 'state', state: 'cancelling' });
    return true;
  }

  cancelAll() { for (const j of this.list) this.cancel(j); }

  // what the API shows of a job
  view(job, { events = false } = {}) {
    return {
      id: job.id, argv: job.argv, label: job.label, kind: job.kind, cwd: job.cwd, root: job.root, daedala: job.copy ? { dir: job.copy.dir, version: job.copy.version, own: job.copy.own } : null,
      state: job.state, created: job.created, started: job.started, ended: job.ended, ms: job.ms ?? null, pid: job.pid, run: job.run ?? null,
      progress: job.progress, code: job.code, result: job.result, ...(events ? { events: job.events } : {}),
    };
  }
}
