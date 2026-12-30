// The one reading of a command line that every front end shares: the CLI (main.js), `daedala plugin` and the commands
// plugins add (plugins/cli.js), and the console, which decides from it what a command line may do before it runs one
// (console/runner.js). Two readings of the same words could disagree about which command they are (an option's value
// read as the command, or the other way round), so there is only this one.
//
// The command is the first word, always. A command line that starts with an option is help when it holds nothing but
// --help, -h or --json; anything else that starts with an option is a usage error.
import { DaedalaError } from '../errors.js';

// the core's options: flags, and options that take a value (--set is repeatable)
export const CORE_FLAGS = ['json', 'force', 'manifest', 'add', 'follow', 'prune', 'unused', 'all', 'dry-run', 'verify', 'stale', 'from-page', 'bake', 'no-bake', 'if-stale', 'yes', 'no-trust', 'allow-loose',
  'wireframe', 'normals', 'axes', 'audit-hit', 'fail-on-error'];
export const CORE_VALUES = ['out', 'view', 'color', 'frame', 'size', 'depth', 'project', 'since', 'limit', 'run', 'source', 'type', 'older-than', 'at', 'key', 'by', 'max-size', 'keep-recent', 'daedala', 'checker', 'url', 'alt', 'kind', 'category', 'diff', 'to', 'root',
  'frames', 'cam', 'fov', 'clip', 'target', 'wait', 'timeout', 'ready', 'query', 'cells', 'prediction', 'scale', 'cube', 'places'];
// `daedala plugin`'s own
export const PLUGIN_FLAGS = ['json', 'trust', 'namespaced', 'yes', 'help'];
export const PLUGIN_VALUES = ['project', 'dir', 'subdir'];
// the core's commands (plugins' commands may not take these names)
export const CORE_COMMANDS = new Set(['find', 'describe', 'graph', 'cook', 'inspect', 'render', 'test', 'doctor', 'project', 'bake', 'log', 'cache', 'outputs',
  'params', 'profile', 'history', 'init', 'demo', 'skill', 'plugin', 'mcp', 'version', 'console', 'catalog', 'guide', 'view', 'build-page', 'shot', 'check']);
const HELP_ONLY = new Set(['--help', '-h', '--json']);

// What an agent may run through the MCP server (cli/mcp.js), and so what the command line may run in a process an MCP call
// started (a bake script, a page build or shot, and what they run in turn: they carry the call's root, context.js runBox):
// its actions; of `project` and `plugin` only what reads, cooks or reviews (the first is what no sub-command means); none of
// the options that trust, or that answer yes on the person's behalf. Trusting a plugin or a project, adding one (a plugin
// added runs its code to describe it; a project added is registered), starting the console and making a project stay
// the person's acts, in their own terminal or the console.
export const MCP_ACTIONS = ['graph', 'cook', 'inspect', 'render', 'test', 'project', 'bake', 'log', 'cache', 'history', 'outputs', 'params', 'profile', 'plugin', 'catalog'];
export const MCP_SUBS = { project: ['list', 'show', 'discover'], plugin: ['list', 'show', 'test', 'run'] };
export const TRUSTING = ['--trust', '--yes', '--no-trust', '--allow-loose'];
// Does this command line trust a project or a plugin? The one rule for every front end: the console asks the person first
// (console/runner.js classify, needsConfirm), and none of these runs through MCP or inside an MCP root (mcpRefusal). Each
// shows what it will trust and writes nothing before the person's yes (cli/consent.js). c: commandOf's reading of the
// command line; help (--help, -h) trusts nothing.
//   project trust (project add only registers: it trusts nothing);
//   init and init --manifest (the project made, or the folder whose manifest is written, is trusted as it is then);
//   plugin trust, plugin add and plugin install with --trust (or --yes), and plugin new (the folder it makes is trusted,
//   or its project is trusted again with the new plugin in it).
export function trusts(c) {
  if (!c?.cmd || c.opts?.help) return false;
  if (c.cmd === 'init') return true;
  if (c.cmd === 'project') return c.sub === 'trust';
  if (c.cmd === 'plugin' && c.kind === 'plugin') { const s = c.sub ?? 'list'; return s === 'trust' || s === 'new' || ((s === 'add' || s === 'install') && !!(c.opts?.trust || c.opts?.yes)); }
  return false;
}
// Does the command line itself say yes to what it trusts, so that no question is asked (cli/consent.js)? --yes; for
// `plugin add` and `plugin install`, --trust too, which has always been that answer there. A command line that says yes
// is one that trusts (trusts above), so the console asks first and MCP refuses it.
export function saysYes(c) {
  if (!c?.opts || c.opts.help) return false;
  return c.opts.yes === true || (c.cmd === 'plugin' && c.kind === 'plugin' && ['add', 'install'].includes(c.sub) && c.opts.trust === true);
}
// (besides the actions: the commands that only read Daedala's own docs, and an MCP server, which works inside the root)
const BOXED_TOO = ['find', 'describe', 'version', 'mcp'];
// Why the command line may not run argv inside an MCP call's root: a DaedalaError ('not_allowed', or the parser's
// 'usage'), or null when it may. forbidden: the options refused (MCP adds --follow, which a tool call cannot stream).
export function mcpRefusal(argv, { forbidden = TRUSTING, commands = [...MCP_ACTIONS, ...BOXED_TOO] } = {}) {
  const bad = Array.isArray(argv) ? argv.find(x => typeof x === 'string' && forbidden.some(f => x === f || x.startsWith(`${f}=`))) : undefined;
  if (bad) return new DaedalaError('not_allowed', `${bad.replace(/=.*$/s, '')} is not taken through MCP, nor in a process an MCP call started.`, { hint: 'Trusting a plugin or a project, running a file in no project, and answering yes on the user\'s behalf, is the user\'s act: in their terminal (`daedala plugin trust`, `daedala project trust`) or in the console.' });
  let c;
  try { c = commandOf(argv); } catch (e) { return e; }
  if (c.cmd === null) return null;
  if (!commands.includes(c.cmd)) return new DaedalaError('not_allowed', `\`${c.cmd}\` is not available through MCP, nor in a process an MCP call started.`, { hint: `There: ${commands.join(', ')}. The user can run \`daedala ${c.cmd}\` in their terminal or the console.` });
  // (the command is the caller's word: an own entry of MCP_SUBS only)
  if (Object.hasOwn(MCP_SUBS, c.cmd)) {
    const sub = c.sub ?? MCP_SUBS[c.cmd][0];
    if (!MCP_SUBS[c.cmd].includes(sub)) {
      const why = c.cmd === 'project' && sub === 'add' ? ' (registering a project is the user\'s act)' : sub === 'trust' ? ' (trusting is the user\'s act)' : '';
      return new DaedalaError('not_allowed', `\`${c.cmd} ${sub}\` is not available through MCP, nor in a process an MCP call started${why}.`, { hint: `There: ${c.cmd} ${MCP_SUBS[c.cmd].join(', ')}. The user can run \`daedala ${c.cmd} ${sub}\` in their terminal or the console.` });
    }
  }
  // (and whatever the lists above let through, a command line that trusts never runs here)
  if (trusts(c)) return new DaedalaError('not_allowed', `\`${c.words.slice(0, 2).join(' ')}\` trusts a project or a plugin, which is not done through MCP, nor in a process an MCP call started.`, { hint: 'Trusting is the user\'s act: in their terminal or in the console.' });
  return null;
}

export const usage = (m, hint = 'Run `daedala --help`.') => Object.assign(new DaedalaError('usage', m, { hint }), { exitCode: 2 });

// The core's options: { _: [words], json, force, ..., set: ['name=value'] }.
export const parseCore = argv => readCore(argv).args;
// The same reading, with where each word it took came from: { args (parseCore's answer), at: { words: [the index in argv
// of each of args._], opts: { name: the index in argv of the value args[name] holds } } }. A caller that checks a value
// and puts what it checked in its place (the MCP server) does so at that index, so the word replaced is the very one the
// command reads, never another word that happens to read the same.
export function readCore(argv) {
  const a = { _: [], json: false, force: false }, at = { words: [], opts: {} };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === '--help' || x === '-h') a.help = true;
    else if (x === '--set') { if (i + 1 >= argv.length) throw usage('--set needs name=value'); (a.set ??= []).push(argv[++i]); }
    else if (x.startsWith('--') && CORE_FLAGS.includes(x.slice(2))) a[x.slice(2)] = true;
    else if (x.startsWith('--') && CORE_VALUES.includes(x.slice(2))) { if (i + 1 >= argv.length) throw usage(`${x} needs a value`); a[x.slice(2)] = argv[++i]; at.opts[x.slice(2)] = i; }
    else if (x.startsWith('--')) throw usage(`unknown option ${x}`);
    else { a._.push(x); at.words.push(i); }
  }
  return { args: a, at };
}

// `daedala plugin`'s options (argv after 'plugin'): { _: [sub, ...], json, trust, project, ... }.
export const parsePlugin = argv => readPlugin(argv).args;
// The same reading with where each word it took came from (as readCore): { args, at: { words, opts } }, indices in argv.
export function readPlugin(argv) {
  const a = { _: [] }, at = { words: [], opts: {} };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === '-h') a.help = true;
    else if (x.startsWith('--') && PLUGIN_FLAGS.includes(x.slice(2))) a[x.slice(2)] = true;
    else if (x.startsWith('--') && PLUGIN_VALUES.includes(x.slice(2))) { if (i + 1 >= argv.length) throw usage(`${x} needs a value`, 'Run `daedala plugin --help`.'); a[x.slice(2)] = argv[++i]; at.opts[x.slice(2)] = i; }
    else if (x.startsWith('--')) throw usage(`unknown option ${x} for plugin commands`, 'Run `daedala plugin --help`.');
    else { a._.push(x); at.words.push(i); }
  }
  return { args: a, at };
}

// A plugin command's own command line (the words after `plugin run`, or after a plugin's command given by its name), read
// once for every reader of it: plugins/cli.js, which hands it to the command, and the MCP server, which checks the paths in
// it first and puts what it checked in their place. Two readings could pair an option with different values (one taking
// --json as --out's value, the other dropping --json first and taking the word after it), so there is only this one.
//
// Daedala's own options come out first, wherever they stand: --json and, for `plugin run` (project: true), --project with
// its value (or --project=<value>). named: the first word left is the command's name (an option there is a usage error).
// Then, of what is left: `--name=value` is the command's option with that value (whatever the value looks like), `--name
// value` takes the next word when it is not an option, and `--name` alone is a flag (true); the other words are the
// command's positional words. A word is never read twice, and the command gets its options and words from this reading.
//
// offset: the index in the caller's argv of words[0]. Returns { name, nameAt, json, project, projectAt: { at, inline },
// flags, positional, argv (the command's own words after its name, in order), values: [{ key, at (the index in the
// caller's argv of the word holding the value), inline (that word is `--key=value`) }], words: [the index in the caller's
// argv of each positional word] }.
export function readCommandArgs(words, { project: takesProject = false, named = false, offset = 0 } = {}) {
  let json = false, project, projectAt;
  const own = [], from = [];
  for (let i = 0; i < words.length; i++) {
    const x = words[i];
    if (x === '--json') { json = true; continue; }
    if (takesProject && x === '--project') { if (i + 1 < words.length) { project = words[++i]; projectAt = { at: offset + i, inline: false }; } continue; }
    if (takesProject && x.startsWith('--project=')) { project = x.slice('--project='.length); projectAt = { at: offset + i, inline: true }; continue; }
    own.push(x); from.push(offset + i);
  }
  let name = null, start = 0;
  if (named && own.length) {
    if (own[0].startsWith('-')) throw usage(`plugin run takes the command's name first, then its options ('${own[0].slice(0, 40)}' is an option).`, 'Run `daedala plugin --help`.');
    name = own[0]; start = 1;
  }
  const flags = {}, positional = [], values = [], at = [];
  for (let j = start; j < own.length; j++) {
    const x = own[j];
    if (!x.startsWith('--')) { positional.push(x); at.push(from[j]); continue; }
    const eq = x.indexOf('=');
    if (eq >= 0) { const k = x.slice(2, eq); flags[k] = x.slice(eq + 1); values.push({ key: k, at: from[j], inline: true }); }
    else if (j + 1 < own.length && !own[j + 1].startsWith('--')) { const k = x.slice(2); flags[k] = own[++j]; values.push({ key: k, at: from[j], inline: false }); }
    else flags[x.slice(2)] = true;
  }
  return { name, nameAt: name === null ? undefined : from[0], json, project, projectAt, flags, positional, argv: own.slice(start), values, words: at };
}

// `plugin run <command> [args...]`: only --project and --json before or after are Daedala's; the rest is the command's.
// The sub-command is the first word that is not one of plugin's options or their values.
function pluginHead(rest) {
  for (let i = 0; i < rest.length; i++) {
    const x = rest[i];
    if (x.startsWith('--') && PLUGIN_VALUES.includes(x.slice(2))) { i++; continue; }
    if (x.startsWith('-')) continue;
    return { sub: x, at: i };
  }
  return { sub: null, at: -1 };
}

// What a command line is: { cmd, sub, words, opts, kind, at }. kind: 'help' (cmd null), 'core', 'plugin' (daedala plugin
// ...), 'plugin-command' (a command a plugin adds), 'console' or 'mcp' (they read their own options). at: where in argv
// each of words is ({ words: [index of words[k]], opts: { name: index of the word holding opts[name] } }, and for `plugin
// run` the command's own line, run: readCommandArgs's reading). Throws a usage error when argv is not a list of strings,
// starts with an option, or (for the core and `plugin`) has an unknown option.
export function commandOf(argv) {
  if (!Array.isArray(argv) || !argv.every(x => typeof x === 'string')) throw usage('argv must be a list of strings, as the CLI takes them.', 'e.g. ["project", "list"]');
  const none = { words: [], opts: {} };
  if (!argv.length || argv.every(x => HELP_ONLY.has(x))) return { cmd: null, sub: null, words: [], opts: { _: [], json: argv.includes('--json'), help: true }, kind: 'help', at: none };
  // `daedala --version` (or -v) is `daedala version`, as the CLI reads it (main.js)
  if (['--version', '-v'].includes(argv.find(a => a !== '--json'))) return commandOf(['version', ...argv.filter(a => !['--version', '-v'].includes(a))]);
  const cmd = argv[0];
  if (cmd.startsWith('-')) throw usage(`'${cmd.slice(0, 40)}' is an option: the command comes first (daedala <command> [options]).`);
  if (cmd === 'console' || cmd === 'mcp') return { cmd, sub: null, words: [cmd], opts: {}, kind: cmd, at: { words: [0], opts: {} } };
  if (cmd === 'plugin') {
    const rest = argv.slice(1), head = pluginHead(rest);
    if (head.sub === 'run') {
      // Daedala's options before `run` (--project <value>, --json: pluginHead passed them over), then the command's own line,
      // read once (readCommandArgs): its name, then its options and words
      const before = readCommandArgs(rest.slice(0, head.at), { project: true, offset: 1 });
      const line = readCommandArgs(rest.slice(head.at + 1), { project: true, named: true, offset: head.at + 2 });
      const project = line.project ?? before.project;
      const opts = { _: [], json: before.json || line.json, ...(project !== undefined ? { project } : {}) };
      const pAt = line.projectAt ?? (before.projectAt && line.project === undefined ? before.projectAt : undefined);
      const at = { words: [0, head.at + 1, ...(line.name === null ? [] : [line.nameAt])], opts: pAt ? { project: pAt.at } : {}, inline: pAt?.inline ? { project: true } : {} };
      return { cmd, sub: 'run', words: [cmd, 'run', ...(line.name === null ? [] : [line.name])], opts, kind: 'plugin', run: line, at };
    }
    const { args: opts, at } = readPlugin(rest);
    return { cmd, sub: opts._[0] ?? 'list', words: [cmd, ...opts._], opts, kind: 'plugin', at: { words: [0, ...at.words.map(i => i + 1)], opts: Object.fromEntries(Object.entries(at.opts).map(([k, i]) => [k, i + 1])) } };
  }
  if (CORE_COMMANDS.has(cmd)) {
    const { args: opts, at } = readCore(argv);
    return { cmd, sub: opts._[1] ?? null, words: opts._, opts, kind: 'core', at };
  }
  // a plugin's command: its options are its own
  return { cmd, sub: null, words: [cmd], opts: { _: [cmd], json: argv.includes('--json') }, kind: 'plugin-command', at: { words: [0], opts: {} } };
}
