// Who is running Daedala, for the run log: the source (cli | mcp | script | console), the run id, the command and, when it
// can be told, the agent or tool driving it.
//
//   source: DAEDALA_SOURCE if set (it overrides), else what the entry point declared (the CLI 'cli', the MCP server 'mcp',
//           the console 'console'), else 'script' (Daedala used as a library, e.g. a bake script).
//   run:    one id per CLI command or MCP call; a library user gets one per process. DAEDALA_RUN joins a parent's run
//           (`daedala bake` passes its own to the bake script it starts).
//   agent:  the MCP client's name and version when it gives them, else DAEDALA_AGENT, else a guess from the environment
//           (CLAUDECODE=1: claude-code; Codex, Gemini CLI and Cursor set their own markers), else none.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { devNull } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { findProjectRoot } from './manifest.js';
import { DaedalaError } from '../errors.js';
import { realish } from './confine.js';

const als = new AsyncLocalStorage();
let processRun = null;
export const newRunId = () => `r${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;

export function detectAgent(env = process.env) {
  if (env.DAEDALA_AGENT) return env.DAEDALA_AGENT;
  if (env.CLAUDECODE === '1' || env.CLAUDE_CODE_ENTRYPOINT) return 'claude-code';
  if (env.CODEX_SANDBOX || env.CODEX_SANDBOX_NETWORK_DISABLED || env.CODEX_HOME) return 'codex';
  if (env.GEMINI_CLI) return 'gemini-cli';
  if (env.CURSOR_TRACE_ID) return 'cursor';
  return null;
}

// The run's context is an object with no prototype, and each field of it is read as its own property only: nothing
// inherited answers for it (Object.prototype.box set by code in the process, or a context whose own '__proto__' key would
// have given it a prototype with a getter for box), so a root is never lifted or widened by what an object inherits.
const field = k => { const s = als.getStore(); return s && Object.hasOwn(s, k) ? s[k] : undefined; };
// a context of its own: the parent's own fields, then those given (never a '__proto__' key: an own property here at most)
function contextOf(...from) {
  const next = Object.create(null);
  for (const o of from) if (o) for (const k of Object.keys(o)) if (k !== '__proto__') next[k] = o[k];
  return next;
}

export function runContext() {
  return {
    source: process.env.DAEDALA_SOURCE || field('source') || 'script',
    run: field('run') || process.env.DAEDALA_RUN || (processRun ??= newRunId()),
    command: field('command') || process.env.DAEDALA_COMMAND || null,
    agent: field('agent') || detectAgent(),
  };
}

// Is this run an agent's through the MCP server? What the MCP server declared, never DAEDALA_SOURCE (which overrides the
// source for the log): a decision about what may run is not the log's to change.
export const viaMcp = () => field('source') === 'mcp';
// Who asked, as the front end declared it (never the environment): 'cli', 'mcp', 'console', or null (a program that imports
// Daedala itself). What may run is decided on this (project/trust.js assertRunnable).
export const declaredSource = () => field('source') ?? null;
// The MCP server's root, for the run of one of its calls: nothing outside it is imported or run. A process an MCP call
// starts (a bake, a page build or shot, and what they run in turn) is held to the same root: the call passes it on as
// DAEDALA_BOX (boxEnv), which this reads when the process declared none of its own. The environment can only add a root,
// never lift one: a run with a root of its own keeps it, and the process's root is the one it started with (read once,
// when Daedala is loaded: code in the process that deletes or changes DAEDALA_BOX afterwards changes nothing, for it or
// for the processes it starts). What such code does with node:fs itself, not through Daedala, no root holds: the
// project's code runs only once the project is trusted.
export const BOX_ENV = 'DAEDALA_BOX';
// (resolved once, here: where it really is, by the native realpath (a folder that is there names itself as the file system
// does). One that cannot be resolved, a loop of links or a folder that is gone, is a root nothing is inside: whatever asks
// is refused, never let out.)
const UNRESOLVED = `${sep}\0daedala: the MCP root could not be resolved`;
// (two roots neither of which holds the other, a call's and the process's: a root nothing is inside either)
const DISJOINT = `${sep}\0daedala: no folder is inside both MCP roots`;
// (confine.js isInside's test, here because confine.js imports this module: this one is used while it loads)
const within = (root, p) => { const r = relative(root, p); return r === '' || (r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r)); };
// The process's root is kept in one place that every copy of Daedala loaded in the process reads (a project's own
// node_modules/daedala, a script's, the one `daedala bake` preloads): globalThis[Symbol.for('daedala.box')], a frozen
// holder on a property that can be neither replaced nor deleted. The first copy that loads makes it; it only ever narrows
// (narrow: a folder inside the one it holds takes its place, one around it changes nothing, one beside it leaves a root
// nothing is inside). Each copy narrows it with DAEDALA_BOX as it finds it when it loads, so a copy loaded after the
// script removed or changed DAEDALA_BOX is held all the same, as long as an earlier copy made the holder first: a process
// a call starts takes Daedala's preload (host/loader-import.js) before any of its own code runs. A process whose own
// code runs before any copy of Daedala loads in it (started without the preload, or by a command that drops it) can put
// a holder of its own there; that is the project's code, which runs only once the project is trusted.
// What it holds is always a folder as the file system names it (resolved by the native realpath when it is narrowed:
// never a relative path, an empty one, or one through a link that could later lead elsewhere) or a root nothing is inside
// (UNRESOLVED, DISJOINT), which nothing changes after. Anything else it is given is refused (a TypeError), never taken.
const BOX_KEY = Symbol.for('daedala.box');
const NOTHING_INSIDE = new Set([UNRESOLVED, DISJOINT]);
// (a root as the file system names it: an absolute path resolved, UNRESOLVED when it cannot be; a root nothing is inside as
// it is; anything else, not an absolute path, a TypeError)
function canonicalBox(at) {
  if (typeof at === 'string' && NOTHING_INSIDE.has(at)) return at;
  if (typeof at !== 'string' || !at || at.includes('\0') || !isAbsolute(at)) throw new TypeError('daedala.box: a root must be an absolute path.');
  try { return realpathSync.native(resolve(at)); } catch { return UNRESOLVED; }
}
function processBox() {
  const had = Object.getOwnPropertyDescriptor(globalThis, BOX_KEY), h = had?.value;
  if (h && typeof h.get === 'function' && typeof h.narrow === 'function') return h;
  let box = null;
  const holder = Object.freeze({
    get: () => box,
    // (only ever narrower: the first root, then a folder inside it; one around it changes nothing, one beside it leaves a
    // root nothing is inside, and such a root stays)
    narrow: at => {
      const p = canonicalBox(at);
      if (box === null) box = p;
      else if (NOTHING_INSIDE.has(box)) return box;
      else if (NOTHING_INSIDE.has(p) || within(box, p)) box = p;
      else if (!within(p, box)) box = DISJOINT;
      return box;
    },
  });
  // (a property something else put there first, and cannot be replaced: this copy keeps its own holder, from now on)
  if (had && !had.configurable) return holder;
  Object.defineProperty(globalThis, BOX_KEY, { value: holder, writable: false, configurable: false, enumerable: false });
  return holder;
}
const PROCESS = processBox();
{
  const v = process.env[BOX_ENV];
  if (v) { let at; try { at = realpathSync.native(resolve(String(v))); } catch { at = UNRESOLVED; } PROCESS.narrow(at); }
}
const processRoot = () => { const b = PROCESS.get(); return b === null || b === undefined ? null : String(b); };
// The root a run is held to: the narrower of its call's (the run's context) and the process's; when neither holds the
// other, a root nothing is inside.
// (a call's root is as the file system names it already: withRunContext resolves it, inside the root around it, before
// the run starts; the process's is the holder's)
export const runBox = () => {
  const call = field('box') ?? null, proc = processRoot();
  if (call === null || proc === null) return call ?? proc;
  if (NOTHING_INSIDE.has(call) || NOTHING_INSIDE.has(proc)) return NOTHING_INSIDE.has(call) ? call : proc;
  return within(proc, call) ? call : within(call, proc) ? proc : DISJOINT;
};
// The root to check a path against, as the file system names it: the run's own root (runBox) is so already, taken as it is
// and never resolved again (a folder on its path swapped for a link since cannot move it); a root a caller gives
// otherwise is resolved, as before.
export const rootReal = b => (b === null || b === undefined ? b : NOTHING_INSIDE.has(b) || b === runBox() ? b : realish(b));
// The process's own root from now on, for a process that becomes an MCP server (cli/mcp.js serve): what it does outside any
// call's context is held to the root too. One way only: a folder inside the root the run is held to now (the call's and
// the process's, runBox), else 'outside_root', resolved once. Returns it.
export function lockBox(root) {
  const at = realpathSync.native(resolve(String(root))), active = runBox();
  if (active && !within(active, at)) throw new DaedalaError('outside_root', `${at} is outside the MCP server's root this process runs in (${active}), so it is not this process's root.`, { hint: 'Inside an MCP root, a root only narrows: give a folder inside it.' });
  PROCESS.narrow(at);
  return at;
}
// Is this run an MCP call's, or inside one: a call through the server, or a process a call started (a bake, a page build or
// shot, and what they run in turn), which carries its root. What an agent may not have done on the person's behalf (look at
// a plugin's code the person has not trusted, run a file in no project, trust) is decided on this.
export const underMcp = () => viaMcp() || !!runBox();
// What a child process's environment carries for the run's MCP root (none outside one), spread into spawn's env over env
// (the environment it is given otherwise): DAEDALA_BOX, and this module as a preload in NODE_OPTIONS (after what env has
// there), so a Node process the child starts takes the root before any of its own code runs (processBox above).
const BOX_PRELOAD = `--import=${import.meta.url}`;
export const boxEnv = (env = process.env) => {
  let b = runBox();
  if (!b) return {};
  // (only a root that is still the folder the file system names: one with a link on its path now is passed on as a root
  // nothing is inside, never as a path the child would resolve through the link)
  // (the environment holds no NUL, so a root nothing is inside goes as a path under the null device, which no folder can be
  // made under: the child resolves it to a root nothing is inside too)
  if (!NOTHING_INSIDE.has(b)) { let now = null; try { now = realpathSync.native(b); } catch { /* gone */ } if (now !== b) b = UNRESOLVED; }
  if (NOTHING_INSIDE.has(b)) b = `${devNull}${sep}daedala: no folder is inside this root`;
  const opts = typeof env?.NODE_OPTIONS === 'string' ? env.NODE_OPTIONS : '';
  return { [BOX_ENV]: String(b), NODE_OPTIONS: opts.split(/\s+/).includes(BOX_PRELOAD) ? opts : [opts, BOX_PRELOAD].filter(Boolean).join(' ') };
};
// --allow-loose on the command line: a file in no project may run (only from the command line).
export const looseAllowed = () => !!field('allowLoose');
export function withAllowLoose(fn) { return als.run(contextOf(als.getStore(), { allowLoose: true }), fn); }

// Run fn with this context (source, command, agent; a fresh run id unless one is given). Nested calls inherit. The MCP
// root only ever narrows: inside one (a call's, or the process's DAEDALA_BOX), a context that gives none (or an empty one)
// keeps it, and one that gives another must give a folder inside it, else 'outside_root'.
// The root given is read once (its own property), made a string once and resolved once (realish), and that resolved path
// is what the run keeps: nothing it was given (a getter, a toString, a relative path, a link) is looked at again.
export function withRunContext(over, fn) {
  const active = runBox(), next = contextOf(als.getStore(), { run: newRunId() });
  const given = over && Object.hasOwn(over, 'box') ? over.box : undefined;
  if (over) for (const k of Object.keys(over)) if (k !== 'box' && k !== '__proto__') next[k] = over[k];
  let box = active ?? null;
  if (given !== undefined && given !== null && given !== '' && given !== false) {
    // (as the file system names it now, by the native realpath: a folder that is not there is a root nothing is inside, never
    // one a link made there later could lead out of)
    const named = String(given), at = named.includes('\0') ? UNRESOLVED : canonicalBox(resolve(named));
    if (at === UNRESOLVED) { next.box = UNRESOLVED; return als.run(next, fn); }
    if (active && !within(active, at)) throw new DaedalaError('outside_root', `${named} is outside this MCP server's root (${active}), so nothing runs with it as its root.`, { hint: 'Inside an MCP call (and in the processes it starts) the root only narrows: give a folder inside it.' });
    box = at;
  }
  if (box) next.box = box; else delete next.box;
  return als.run(next, fn);
}

const isCacheUnderDot = dir => dir && dir.replace(/[\\/]+$/, '').endsWith(join('.daedala', 'cache'));

// Where a cook's project and state are. root: the folder holding daedala.json (null outside a project). state: the
// .daedala folder its log, cache index, graph snapshots and outputs record live in: the project's, else the one holding the
// cache, else (a cache folder given explicitly, as tests do) the cache folder itself.
export function cookLocation(graph, cacheDir, explicit) {
  const clean = cacheDir.replace(/[\\/]+$/, '');
  const anchor = graph.file ? dirname(graph.file) : isCacheUnderDot(clean) ? dirname(dirname(clean)) : explicit ? null : process.cwd();
  const root = anchor ? findProjectRoot(anchor) : null;
  const state = root ? join(root, '.daedala') : isCacheUnderDot(clean) ? dirname(clean) : clean;
  return { root, state };
}
