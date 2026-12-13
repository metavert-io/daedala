// The one reading of a command line that every front end shares: the CLI (main.js), `daedala plugin` and the commands
// plugins add (plugins/cli.js), and the console, which decides from it what a command line may do before it runs one
// (console/runner.js). Two readings of the same words could disagree about which command they are (an option's value
// read as the command, or the other way round), so there is only this one.
//
// The command is the first word, always. A command line that starts with an option is help when it holds nothing but
// --help, -h or --json; anything else that starts with an option is a usage error.
import { DaedalaError } from '../errors.js';

// the core's options: flags, and options that take a value (--set is repeatable)
export const CORE_FLAGS = ['json', 'force', 'manifest', 'add', 'follow', 'prune', 'unused', 'all', 'dry-run', 'verify', 'stale', 'from-page', 'bake', 'no-bake', 'if-stale', 'yes', 'no-trust', 'allow-loose'];
export const CORE_VALUES = ['out', 'view', 'color', 'frame', 'size', 'depth', 'project', 'since', 'limit', 'run', 'source', 'type', 'older-than', 'at', 'key', 'by', 'max-size', 'keep-recent', 'daedala', 'checker', 'url', 'alt', 'kind', 'category', 'diff', 'to', 'root'];
// `daedala plugin`'s own
export const PLUGIN_FLAGS = ['json', 'trust', 'namespaced', 'yes', 'help'];
export const PLUGIN_VALUES = ['project', 'dir', 'subdir'];
// the core's commands (plugins' commands may not take these names)
export const CORE_COMMANDS = new Set(['find', 'describe', 'graph', 'cook', 'inspect', 'render', 'test', 'doctor', 'project', 'bake', 'log', 'cache', 'outputs',
  'params', 'profile', 'history', 'init', 'demo', 'skill', 'plugin', 'mcp', 'version', 'console', 'catalog', 'guide', 'view', 'build-page']);
const HELP_ONLY = new Set(['--help', '-h', '--json']);

export const usage = (m, hint = 'Run `daedala --help`.') => Object.assign(new DaedalaError('usage', m, { hint }), { exitCode: 2 });

// The core's options: { _: [words], json, force, ..., set: ['name=value'] }.
export function parseCore(argv) {
  const a = { _: [], json: false, force: false };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === '--help' || x === '-h') a.help = true;
    else if (x === '--set') { if (i + 1 >= argv.length) throw usage('--set needs name=value'); (a.set ??= []).push(argv[++i]); }
    else if (x.startsWith('--') && CORE_FLAGS.includes(x.slice(2))) a[x.slice(2)] = true;
    else if (x.startsWith('--') && CORE_VALUES.includes(x.slice(2))) { if (i + 1 >= argv.length) throw usage(`${x} needs a value`); a[x.slice(2)] = argv[++i]; }
    else if (x.startsWith('--')) throw usage(`unknown option ${x}`);
    else a._.push(x);
  }
  return a;
}

// `daedala plugin`'s options (argv after 'plugin'): { _: [sub, ...], json, trust, project, ... }.
export function parsePlugin(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === '-h') a.help = true;
    else if (x.startsWith('--') && PLUGIN_FLAGS.includes(x.slice(2))) a[x.slice(2)] = true;
    else if (x.startsWith('--') && PLUGIN_VALUES.includes(x.slice(2))) { if (i + 1 >= argv.length) throw usage(`${x} needs a value`, 'Run `daedala plugin --help`.'); a[x.slice(2)] = argv[++i]; }
    else if (x.startsWith('--')) throw usage(`unknown option ${x} for plugin commands`, 'Run `daedala plugin --help`.');
    else a._.push(x);
  }
  return a;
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

// What a command line is: { cmd, sub, words, opts, kind }. kind: 'help' (cmd null), 'core', 'plugin' (daedala plugin ...),
// 'plugin-command' (a command a plugin adds), 'console' or 'mcp' (they read their own options). Throws a usage error
// when argv is not a list of strings, starts with an option, or (for the core and `plugin`) has an unknown option.
export function commandOf(argv) {
  if (!Array.isArray(argv) || !argv.every(x => typeof x === 'string')) throw usage('argv must be a list of strings, as the CLI takes them.', 'e.g. ["project", "list"]');
  if (!argv.length || argv.every(x => HELP_ONLY.has(x))) return { cmd: null, sub: null, words: [], opts: { _: [], json: argv.includes('--json'), help: true }, kind: 'help' };
  // `daedala --version` (or -v) is `daedala version`, as the CLI reads it (main.js)
  if (['--version', '-v'].includes(argv.find(a => a !== '--json'))) return commandOf(['version', ...argv.filter(a => !['--version', '-v'].includes(a))]);
  const cmd = argv[0];
  if (cmd.startsWith('-')) throw usage(`'${cmd.slice(0, 40)}' is an option: the command comes first (daedala <command> [options]).`);
  if (cmd === 'console' || cmd === 'mcp') return { cmd, sub: null, words: [cmd], opts: {}, kind: cmd };
  if (cmd === 'plugin') {
    const rest = argv.slice(1), head = pluginHead(rest);
    if (head.sub === 'run') {
      const opts = { _: [], json: rest.includes('--json') };
      for (let i = 0; i < rest.length; i++) if (rest[i] === '--project' && i + 1 < rest.length) opts.project = rest[i + 1];
      return { cmd, sub: 'run', words: [cmd, 'run', ...rest.slice(head.at + 1, head.at + 2)], opts, kind: 'plugin', runAt: head.at + 1 };
    }
    const opts = parsePlugin(rest);
    return { cmd, sub: opts._[0] ?? 'list', words: [cmd, ...opts._], opts, kind: 'plugin' };
  }
  if (CORE_COMMANDS.has(cmd)) {
    const opts = parseCore(argv);
    return { cmd, sub: opts._[1] ?? null, words: opts._, opts, kind: 'core' };
  }
  // a plugin's command: its options are its own
  return { cmd, sub: null, words: [cmd], opts: { _: [cmd], json: argv.includes('--json') }, kind: 'plugin-command' };
}
