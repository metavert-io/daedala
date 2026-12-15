// How the console runs a command line. The API mirrors the CLI: POST /api/run { argv } gives the same JSON as
// `daedala <argv> --json`. Two ways to get it:
//
//   in-process  capture(argv, { source: 'console' }): quick commands that read files (project, log, cache, history,
//               outputs, profile, params set, version, ...). One at a time (capture swaps the CLI's output, and --set and
//               the working folder are process-wide), so each is short.
//   a process   `node <daedala>/bin/daedala.js <argv> --json` with DAEDALA_SOURCE=console: anything that cooks, bakes,
//               tests, renders, fetches or runs a plugin's code (a job: it streams progress, can be cancelled and never
//               blocks the server), and anything that loads a project's scenes or plugins when that project has its own
//               copy of Daedala in node_modules (its scenes import that copy, and its keys are made with its engine).
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capture } from '../cli/main.js';
import { trustRootOf } from '../project/trust.js';
import { resolveProjectDir } from '../project/registry.js';
import { newRunId } from '../project/context.js';
import { commandOf, trusts } from '../cli/argv.js';

import { OWN_ROOT, OWN_VERSION, daedalaFor } from '../project/copy.js';
export { OWN_ROOT, OWN_VERSION, daedalaFor };

// commands that run long: always a process of their own
const LONG = new Set(['cook', 'inspect', 'render', 'test', 'bake', 'doctor', 'demo', 'init', 'build-page', 'shot']);
// commands that load a project's scenes or plugins: they need the project's own Daedala
const LOADS = new Set(['graph', 'cook', 'inspect', 'render', 'test', 'params', 'describe', 'find', 'doctor', 'bake', 'plugin', 'demo', 'catalog', 'build-page']);
const SCENE_ARG = new Set(['graph', 'cook', 'inspect', 'render']);

// What a command line is and where it runs: { cmd, sub, long, loads, refused?, needsConfirm? }. It is read by the same
// parser the CLI uses (src/cli/argv.js), so what is checked here is what runs: the command is argv[0]. needsConfirm: the
// command line trusts a project or a plugin (argv.js trusts, the one rule for it), so the request must say confirm: true,
// which the console's own pages send only after the person said yes.
export function classify(argv) {
  let c;
  try { c = commandOf(argv); } catch (e) { return { refused: { code: e.code ?? 'usage', message: e.message, hint: e.hint ?? 'e.g. { "argv": ["project", "list"] }' } }; }
  const { cmd, sub } = c;
  if (cmd === 'mcp' || cmd === 'console') return { cmd, refused: { code: 'not_here', message: `\`daedala ${cmd}\` runs on its own; the console does not start it.`, hint: cmd === 'console' ? 'The console is already running.' : 'Run `daedala mcp` from your agent.' } };
  if (argv.includes('--allow-loose')) return { cmd, refused: { code: 'not_here', message: 'A file in no project never runs through the console.', hint: 'Trust its folder (`daedala project trust <dir>`), or run it yourself on the command line with --allow-loose.' } };
  if (argv.includes('--follow')) return { cmd, refused: { code: 'not_here', message: '--follow streams; the console streams the log through /api/log/stream.', hint: 'Leave out --follow.' } };
  const r = { cmd, sub, words: c.words, opts: c.opts, long: false, loads: false, needsConfirm: trusts(c) };
  if (!cmd) return r;   // help
  if (c.kind === 'plugin-command') { r.long = true; r.loads = true; r.plugin = true; return r; }   // a plugin's command
  if (cmd === 'plugin') {
    const s = sub ?? 'list';
    r.loads = true;
    r.long = ['add', 'install', 'trust', 'test', 'run'].includes(s) || !['list', 'show', 'remove', 'new'].includes(s);
    return r;
  }
  if (cmd === 'project') { r.long = sub === 'discover' || sub === 'thumbnail'; return r; }
  if (cmd === 'params') { r.loads = sub !== 'set' && sub !== 'unset'; return r; }
  r.long = LONG.has(cmd);
  r.loads = LOADS.has(cmd);
  return r;
}

// The projects a command line works on, as trust sees them (project/trust.js trustRootOf: with a daedala.json or without
// one): --project; else every scene or folder it names (graph, cook, inspect, render, test, params), the project it names
// (build-page, view, shot, project thumbnail); else the working folder's. A file in no project counts as its own folder, so
// nothing the console runs escapes the trust check. Read from the parsed command line (an option's value is not an
// option), resolved from the command's own working folder.
export function projectsOf(argv, cwd, c = classify(argv)) {
  const here = cwd ?? process.cwd(), w = c.words ?? [];
  // a project named by folder or registered name; one that cannot be found stays its path (it is then not trusted:
  // the check fails closed, never "no project")
  const named = ref => { const d = resolve(here, ref); try { return resolveProjectDir(existsSync(d) && statSync(d).isDirectory() ? d : ref, here); } catch { return d; } };
  const of = p => { const abs = resolve(here, p); return trustRootOf(abs) ?? (existsSync(abs) && statSync(abs).isDirectory() ? abs : dirname(abs)); };
  const roots = [];
  // what the command runs first (the CLI reads positional targets before --project), then --project
  if (SCENE_ARG.has(c.cmd)) roots.push(...w.slice(1, 2).map(of));
  else if (c.cmd === 'test') roots.push(...w.slice(1).map(of));
  else if (c.cmd === 'params' && c.sub !== 'set' && c.sub !== 'unset') roots.push(...w.slice(1).map(of));
  else if ((c.cmd === 'build-page' || c.cmd === 'view' || c.cmd === 'shot') && w[1]) { const r = named(w[1]); roots.push(trustRootOf(r) ?? r); }
  else if (c.cmd === 'project' && c.sub === 'thumbnail' && w[2]) { const r = named(w[2]); roots.push(trustRootOf(r) ?? r); }
  if (typeof c.opts?.project === 'string' && c.opts.project) { const r = named(c.opts.project); roots.push(trustRootOf(r) ?? r); }
  if (!roots.length) roots.push(trustRootOf(here) ?? here);
  return [...new Set(roots)];
}
export const projectOf = (argv, cwd, c = classify(argv)) => projectsOf(argv, cwd, c)[0] ?? null;

// Does this command line import or run its project's code (its scenes, its own plugins' commands, its manifest's
// commands)? Then the project must be trusted here (project/trust.js) before the console runs it. Commands that only load
// plugins to list them (find, describe, catalog, doctor, plugin list and show) need not ask: the plugin loader leaves an
// untrusted project's own plugins out.
export function runsProjectCode(c) {
  if (c.plugin) return true;   // a plugin's command
  // (shot: the page is the project's code, run in a browser)
  if (['graph', 'cook', 'inspect', 'render', 'test', 'bake', 'build-page', 'shot'].includes(c.cmd)) return true;
  if (c.cmd === 'params') return c.sub !== 'set' && c.sub !== 'unset';
  if (c.cmd === 'project') return c.sub === 'thumbnail';
  if (c.cmd === 'plugin') return ['test', 'run'].includes(c.sub);
  return false;
}

// The command line to run once the person said yes in the console's dialog (the request's confirm: true): one that trusts
// gets --yes, the answer a command that trusts takes when it cannot ask (cli/consent.js: a job has no terminal, and an
// in-process run's output is not one), and without which it writes nothing. Put right after the command's first word,
// where no option can take it as its value.
export const answered = (argv, c, confirm) => (c.needsConfirm && confirm === true && !argv.includes('--yes') ? [argv[0], '--yes', ...argv.slice(1)] : argv);

// The plan for one command line: { ...classify, root, copy, via: 'in-process' | 'process' }
export function plan(argv, { cwd } = {}) {
  const c = classify(argv);
  if (c.refused) return c;
  const roots = projectsOf(argv, cwd, c), root = roots[0] ?? null;
  const copy = daedalaFor(root);
  const via = c.long || (c.loads && !copy.own) ? 'process' : 'in-process';
  return { ...c, root, roots, copy, via };
}

// ------------------------------------------------------------------ in-process, one at a time
let chain = Promise.resolve();
export function runInProcess(argv, { cwd, run = newRunId() } = {}) {
  const job = chain.then(async () => {
    const prev = process.cwd();
    if (cwd) process.chdir(cwd);
    const t0 = performance.now();
    try {
      const { code, result } = await capture(argv, { source: 'console', run });
      return { code, result, run, ms: +(performance.now() - t0).toFixed(1) };
    } finally { if (cwd) { try { process.chdir(prev); } catch { /* the old folder went away */ } } }
  });
  chain = job.catch(() => {});
  return job;
}

// ------------------------------------------------------------------ the command line as text, for "Copy as CLI"
const quote = a => (/^[A-Za-z0-9_\-+=.,/:@%^]+$/.test(a) ? a : `'${String(a).replace(/'/g, `'\\''`)}'`);
export function cliText(argv, { cwd } = {}) {
  const line = ['daedala', ...argv.filter(a => a !== '--json')].map(quote).join(' ');
  return cwd ? `cd ${quote(cwd)} && ${line}` : line;
}
