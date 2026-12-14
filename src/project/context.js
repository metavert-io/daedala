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
import { dirname, join, resolve, sep } from 'node:path';
import { findProjectRoot } from './manifest.js';
import { DaedalaError } from '../errors.js';
import { isInside, realish } from './confine.js';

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

export function runContext() {
  const c = als.getStore() ?? {};
  return {
    source: process.env.DAEDALA_SOURCE || c.source || 'script',
    run: c.run || process.env.DAEDALA_RUN || (processRun ??= newRunId()),
    command: c.command || process.env.DAEDALA_COMMAND || null,
    agent: c.agent || detectAgent(),
  };
}

// Is this run an agent's through the MCP server? What the MCP server declared, never DAEDALA_SOURCE (which overrides the
// source for the log): a decision about what may run is not the log's to change.
export const viaMcp = () => (als.getStore() ?? {}).source === 'mcp';
// Who asked, as the front end declared it (never the environment): 'cli', 'mcp', 'console', or null (a program that imports
// Daedala itself). What may run is decided on this (project/trust.js assertRunnable).
export const declaredSource = () => (als.getStore() ?? {}).source ?? null;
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
const ENV_BOX = (() => {
  const v = process.env[BOX_ENV];
  if (!v) return null;
  try { return realpathSync.native(resolve(String(v))); } catch { return UNRESOLVED; }
})();
export const runBox = () => (als.getStore() ?? {}).box ?? ENV_BOX;
// What a child process's environment carries for the run's MCP root (none outside one): spread into spawn's env.
export const boxEnv = () => { const b = runBox(); return b ? { [BOX_ENV]: String(b) } : {}; };
// --allow-loose on the command line: a file in no project may run (only from the command line).
export const looseAllowed = () => !!(als.getStore() ?? {}).allowLoose;
export function withAllowLoose(fn) { return als.run({ ...(als.getStore() ?? {}), allowLoose: true }, fn); }

// Run fn with this context (source, command, agent; a fresh run id unless one is given). Nested calls inherit. The MCP
// root only ever narrows: inside one (a call's, or the process's DAEDALA_BOX), a context that gives none (or an empty one)
// keeps it, and one that gives another must give a folder inside it, else 'outside_root'.
// The root given is read once (its own property), made a string once and resolved once (realish), and that resolved path
// is what the run keeps: nothing it was given (a getter, a toString, a relative path, a link) is looked at again.
export function withRunContext(over, fn) {
  const parent = als.getStore() ?? {}, active = parent.box ?? ENV_BOX, next = { ...parent, run: newRunId() };
  const given = over && Object.hasOwn(over, 'box') ? over.box : undefined;
  if (over) for (const k of Object.keys(over)) if (k !== 'box') next[k] = over[k];
  let box = active ?? null;
  if (given !== undefined && given !== null && given !== '' && given !== false) {
    const named = String(given), at = realish(named);
    if (active && !isInside(active, at)) throw new DaedalaError('outside_root', `${named} is outside this MCP server's root (${active}), so nothing runs with it as its root.`, { hint: 'Inside an MCP call (and in the processes it starts) the root only narrows: give a folder inside it.' });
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
