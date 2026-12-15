// `daedala bake [name]`: run one of the manifest's bakes in the project folder, as part of this run, and log it. The bake
// script's own cooks join the run (DAEDALA_RUN, DAEDALA_SOURCE, DAEDALA_COMMAND and DAEDALA_AGENT are passed to it), so
// the log shows the bake and every node it cooked together.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { DaedalaError } from '../errors.js';
import { readManifest } from './manifest.js';
import { boxEnv, runContext } from './context.js';
import { logEvent, flushLog } from './log.js';
import { ensureRegistered } from './registry.js';
import { fileSummary } from './show.js';
import { assertRunnable } from './trust.js';

export function pickBake(manifest, name) {
  const bakes = manifest.bakes;
  if (!bakes.length) throw new DaedalaError('no_bakes', `${manifest.name}'s daedala.json lists no bakes.`, { hint: 'Add one: "bakes": [{ "name": "bake", "run": "node bake.mjs", "outputs": ["web/public/data/**"] }].' });
  if (!name) {
    if (bakes.length === 1) return bakes[0];
    const d = bakes.find(b => b.name === 'bake');
    if (d) return d;
    throw new DaedalaError('which_bake', `${manifest.name} has ${bakes.length} bakes.`, { hint: `Name one: ${bakes.map(b => b.name).join(', ')}.` });
  }
  const b = bakes.find(x => x.name === name);
  if (!b) throw new DaedalaError('unknown_bake', `${manifest.name} has no bake '${name}'.`, { hint: `Bakes: ${bakes.map(x => x.name).join(', ')}.` });
  return b;
}

// A manifest's command (a bake's run, page.shot, "cli") run by the shell, with arguments the shell never parses: on macOS
// and Linux `sh -c '<cmd> "$@"' <label> <args...>`, so each argument arrives as it is. On Windows, cmd.exe has no safe way
// to pass them: a command with arguments is refused there, one without runs as it is. Returns spawn's { file, args, shell }.
export function shellSpawn(cmd, args = [], { label = 'daedala', what = 'This command', platform = process.platform } = {}) {
  if (platform === 'win32') {
    if (args.length) throw new DaedalaError('shell_args_windows', `${what} needs values passed to it through the shell, which Daedala does not do on Windows (cmd.exe cannot be given them safely).`, { hint: 'Run it without extra values, or use macOS, Linux or WSL.' });
    return { file: cmd, args: [], shell: true };
  }
  return { file: '/bin/sh', args: ['-c', args.length ? `${cmd} "$@"` : cmd, label, ...args.map(String)], shell: false };
}
// a command line as text, for the log and for people (never run)
export const shellText = (cmd, args = []) => [cmd, ...args.map(a => (/^[A-Za-z0-9_\-+=.,/:@]+$/.test(a) ? a : `'${String(a).replace(/'/g, `'\\''`)}'`))].join(' ');

// Run it. quiet: keep the script's output (its last lines come back as tail) instead of passing it through.
export async function runBake(dir, name, { quiet = false, extraArgs = [] } = {}) {
  const { manifest } = readManifest(dir);
  // a bake is the project's own command: only a trusted project's (the command line, MCP and the console)
  assertRunnable(dir, { what: `its bake${name ? ` ${name}` : ''}` });
  const bake = pickBake(manifest, name);
  const sh = shellSpawn(bake.run, extraArgs, { label: 'daedala-bake', what: `bake ${bake.name}` });
  ensureRegistered(dir, 'bake');
  const c = runContext(), state = join(dir, '.daedala');
  const cmd = shellText(bake.run, extraArgs);
  logEvent(state, { type: 'bake.start', project: manifest.name, bake: bake.name, run_cmd: cmd });
  flushLog(state);
  // the script starts with Daedala's loader hooks, so its own imports of .ts scenes work under node_modules too
  const hooks = `--import=${new URL('../host/loader-import.js', import.meta.url).href}`;
  // (through MCP, the server's root goes with it: what the script writes or reads through Daedala stays inside it, as the
  // call's own would; context.js boxEnv)
  const base = { ...process.env, NODE_OPTIONS: [process.env.NODE_OPTIONS, hooks].filter(Boolean).join(' '), DAEDALA_RUN: c.run, DAEDALA_SOURCE: c.source, DAEDALA_COMMAND: `bake ${bake.name}`, ...(c.agent ? { DAEDALA_AGENT: c.agent } : {}) };
  const t0 = Date.now(), env = { ...base, ...boxEnv(base) };
  const tail = [];
  const exit = await new Promise(res => {
    // the extra values reach the command as arguments ("$@"), never as shell text
    const child = spawn(sh.file, sh.args, { cwd: dir, env, shell: sh.shell, stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit' });
    if (quiet) for (const s of [child.stdout, child.stderr]) s.on('data', d => { tail.push(...String(d).split('\n').filter(Boolean)); if (tail.length > 60) tail.splice(0, tail.length - 60); });
    child.on('error', () => res(127));
    child.on('close', code => res(code ?? 1));
  });
  const ms = Date.now() - t0, out = fileSummary(dir, bake.outputs, 0);
  const written = bake.outputs.length ? fileSummary(dir, bake.outputs, Infinity).files.filter(f => f.mtime && Date.parse(f.mtime) >= t0 - 1000).length : 0;
  const outputs = { count: out.count, bytes: out.bytes, written };
  logEvent(state, { type: 'bake.end', project: manifest.name, bake: bake.name, ok: exit === 0, exit, ms, outputs });
  flushLog(state);
  return { project: manifest.name, dir, bake: bake.name, run: c.run, command: cmd, ok: exit === 0, exit, ms, outputs, ...(quiet ? { tail: tail.slice(-30) } : {}) };
}
