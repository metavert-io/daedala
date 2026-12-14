// daedala mcp: a Model Context Protocol server over stdio (newline-delimited JSON-RPC), so agents can drive Daedala as tools.
// Three tools, the same as the command line (and run through it, so the answers are identical):
//   daedala_find      list ops, or those matching some words
//   daedala_describe  one op: settings, inputs, example, pitfalls
//   daedala_run       graph | cook | inspect | render | test on a scene file (render also returns the picture), and the
//                     project commands: project, bake, log, cache, history, outputs, params, profile, plugin and catalog;
//                     `args` carries the rest of the command line, `set` the params for the run
// Runs are logged with source 'mcp' and the client's name and version (from initialize) as the agent.
//
// An agent is not the person: what it can reach is fenced in. The server has a root (--root <dir>, else the project
// holding the working folder, else the working folder) and every path a call names (a scene, a project, --out, --dir,
// --daedala, a folder to search, a plugin's path) must stay inside it, links followed. Only the actions above run, and
// of `project` and `plugin` only what reads, cooks or reviews: nothing through MCP trusts a plugin or a project (no
// plugin trust, no --trust or --yes, no project add, which trusts what it adds), starts the console or another MCP
// server, or makes a project. Trusting stays a person's act, in their terminal or the console.
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { capture } from './main.js';
import { MCP_ACTIONS, MCP_SUBS, TRUSTING, commandOf, mcpRefusal } from './argv.js';
import { findProjectRoot } from '../project/manifest.js';
import { resolveProjectDir } from '../project/registry.js';
import { findRoot } from '../plugins/load.js';
import { parseSource } from '../plugins/sources.js';
import { DaedalaError } from '../errors.js';
import { inRealFolder, isInside, isStrictlyInside, readPlainFile, realish } from '../project/confine.js';
import { lockBox, runBox } from '../project/context.js';

// the actions, and of the actions with sub-commands those an agent may use (the first is what no sub-command means): the
// lists every front end reads (argv.js), which a process an MCP call started is held to as well
// (no plugin add or install: fetching and looking at a plugin from elsewhere runs its code, with the network open, and
// changes the project's package.json: the user's to do)
export const ACTIONS = MCP_ACTIONS;
export const SUBS = MCP_SUBS;
// options that trust, or that confirm on the person's behalf, or that stream: never through MCP
const FORBIDDEN = [...TRUSTING, '--follow'];
// options whose value is a path
const PATH_OPTS = ['out', 'dir', 'daedala', 'project'];
// a plugin command's own options taken as paths (it gets its options as given; these are checked first)
const PLUGIN_PATH_OPTS = ['out', 'dir', 'daedala'];
const SCENE_ACTIONS = ['graph', 'cook', 'inspect', 'render', 'test'];
// actions that work on a project (the `project` field, else the one holding the working folder)
const PROJECT_ACTIONS = ['bake', 'log', 'cache', 'history', 'outputs', 'params', 'profile'];

const tools = root => [
  { name: 'daedala_find', description: 'List Daedala ops (procedural geometry, fields, simulation, code), or those matching some words.', inputSchema: { type: 'object', properties: { words: { type: 'string', description: "e.g. 'water' or 'curve resample'" } } } },
  { name: 'daedala_describe', description: "One op's settings (types, defaults, ranges), inputs, an example call and its pitfalls. Read this before using an op.", inputSchema: { type: 'object', properties: { op: { type: 'string' } }, required: ['op'] } },
  {
    name: 'daedala_run',
    description: `Run a scene file (.ts/.js whose default export is graph(...)): 'graph' shows its nodes; 'cook' computes it; 'inspect' gives one node's counts, bounds, attribute ranges, mesh defects, fields and frames; 'render' draws one node to a PNG (returned as an image); 'test' runs its asserts (a file or a folder). Project actions (the same as the CLI's commands; args holds the rest of the command line): 'project' (args: list | show [dir] | discover [roots] [--add]: discovery registers projects without trusting them), 'bake' (args: [name]: run a bake from daedala.json), 'log' (args: --since 1h, --limit n, --run id, --type cook|node|assert|bake|output), 'cache' (sizes; args: --prune --older-than 7d | --unused | --all, --dry-run), 'history' (graph snapshots; args: [graph] [--at hash] | --key <cache key>: which graph version made it), 'outputs' (the files written and the nodes that made them; args: [file] [--verify]), 'params' (the scenes' params and values; args: [scene] | set name=value | unset name), 'profile' (time and memory by node and op from the log; args: --since, --run, --by ms|peak). \`set\` gives params for this run. 'plugin' runs \`daedala plugin\` with args: ['list'], ['show', name], ['test'], ['run', command, ...] (adding or installing a plugin is the user's to do). 'catalog' lists everything Daedala can do (ops, solvers, nodes, page modules, commands, plugins, presets) with how to use each; args: words to search, or a name for one entry in full, and ['--kind', 'op'|'solver'|'node'|'module'|'command'|'plugin'|'preset']. Every path (scene, project, --out, --dir, a folder to search, a plugin's path) must be inside ${root}. Trusting a plugin or a project (plugin trust, --trust, --yes, project add, project trust) is the user's to do in their terminal or the console, never through this tool; so are init, console and demo. Errors come back as { code, message, node, op, hint }.`,
    inputSchema: {
      type: 'object', required: ['action'],
      properties: {
        action: { type: 'string', enum: ACTIONS },
        set: { type: 'object', description: "Params for this run, as --set name=value: e.g. { wind: 8 } (scenes read them with g.param).", additionalProperties: true },
        scene: { type: 'string', description: `Path to the scene file (or, for test, a folder), inside ${root}. Needed by graph, cook, inspect, render and test.` },
        project: { type: 'string', description: `For project actions: the project folder or registered name, inside ${root} (default: the project holding the working folder).` },
        args: { type: 'array', items: { type: 'string' }, description: "The rest of the command line, as the CLI takes it, e.g. ['discover'] for project or ['--since', '2h'] for log. --project is not taken here: use the project field." },
        node: { type: 'string', description: 'The node, for inspect and render (cook: optional, cooks just that node).' },
        view: { type: 'string', enum: ['persp', 'top', 'front', 'side', 'sheet'] },
        color: { type: 'string', description: 'Colour a render by this attribute or layer.' },
        size: { type: 'string', description: "e.g. '960x640'" },
        checker: { type: 'number', description: 'Render with a checker texture through the uv attribute, this many squares across (judges an unwrap).' },
        force: { type: 'boolean', description: 'Ignore the cache.' },
      },
    },
  },
];

// ------------------------------------------------------------------ the root, and paths inside it
// The server's root: --root (an existing folder), else the project holding the working folder, else the working folder;
// always a real path.
export function mcpRoot(given, cwd = process.cwd()) {
  if (given !== undefined && given !== null && given !== '') {
    const abs = resolve(cwd, String(given));
    let st = null;
    try { st = statSync(abs); } catch { /* below */ }
    if (!st?.isDirectory()) throw Object.assign(new DaedalaError('usage', `--root ${abs} is not a folder.`, { hint: 'Give the folder the MCP server may work in: daedala mcp --root <dir>.' }), { exitCode: 2 });
    return realpathSync.native(abs);
  }
  const p = findProjectRoot(cwd) ?? cwd;
  try { return realpathSync.native(p); } catch { return resolve(p); }
}

// a path with links followed as far as it exists, a dangling link to where it leads (confine.js realish, the one copy)
const inside = (root, p) => { const r = relative(root, p); return r === '' || (r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r)); };
// inside, for a path whose links may not resolve at all (a loop): never inside
const insideReal = (root, p) => { try { return inside(root, realish(p)); } catch { return false; } };

const refuse = (code, message, hint) => ({ code: 2, result: { ok: false, error: { code, message, ...(hint ? { hint } : {}) } } });
const outside = (what, p, root) => refuse('outside_root', `${what} ${p} is ${p === root ? "this MCP server's root itself, not a file in it" : "outside this MCP server's root"} (${root}).`, `Paths through MCP stay inside ${root}. To work elsewhere, the user starts \`daedala mcp --root <dir>\` there.`);

// What a daedala_run call may not do: { refused } (the refusal to send back), or { argv } when it may run: the command line
// with every path it checked replaced by where that path really is (confine.js realish, the kernel's way: links followed
// left to right, `..` from where the walk really is), so the command uses exactly what was checked, never the text again.
// Each checked path goes back at the very word the command reads it from: argv.js reads the command line once and says
// where each word and option value is (commandOf's at, and for a plugin's command its own line), so a value is never
// looked for again by its text (two options with the same text, or a word that reads like another's value, cannot swap).
// argv is the command line as it will run (call() makes it so first); cwd is where it runs.
function check(a, argv, root, cwd) {
  const put = new Map();   // index in argv -> what goes there: the checked path
  const refused = checkPaths(a, argv, root, cwd, put);
  if (refused) return { refused };
  const out = [...argv];
  for (const [i, w] of put) out[i] = w;
  return { argv: out };
}
function checkPaths(a, argv, root, cwd, put) {
  const forbidden = argv.find(x => FORBIDDEN.some(f => x === f || x.startsWith(`${f}=`)));
  if (forbidden) return refuse('not_allowed', `${forbidden.replace(/=.*$/s, '')} is not taken through MCP.`, 'Trusting a plugin or a project, and answering yes on the user\'s behalf, is the user\'s act: in their terminal (`daedala plugin trust`, `daedala project trust`) or in the console. --follow streams, which a tool call cannot.');
  if (Array.isArray(a.args) && a.args.map(String).some(x => x === '--project' || x.startsWith('--project='))) return refuse('not_allowed', '--project is not taken in args.', 'Give the project in the project field.');
  // the actions an agent may use, of project and plugin only what reads, cooks or reviews (argv.js, the lists every front
  // end reads)
  const no = mcpRefusal(argv, { forbidden: [], commands: MCP_ACTIONS });
  if (no) return refuse(no.code ?? 'usage', no.message, no.hint);
  const c = commandOf(argv), at = c.at;
  // (the path as given, from the working folder, its `..` taken where the walk really is: never cut out of the text first)
  const abs = p => { const s = String(p); return isAbsolute(s) ? s : `${cwd}${sep}${s}`; };
  const here = p => realish(abs(p));
  // (a path that names a file to write: its folders where they really are, its own name never followed; one that ends in
  // no file's name (`/`, `.`, `..`) names no file, and is refused: confine.js inRealFolder, 'bad_path')
  const hereFile = p => inRealFolder(abs(p));
  const set = (i, real) => { put.set(i, real); return real; };
  // a project, by folder or registered name: where the command will work
  const projectAt = ref => { const d = here(ref); let dir = false; try { dir = statSync(d).isDirectory(); } catch { /* a registered name */ } return realish(resolveProjectDir(dir ? d : ref, cwd)); };
  // the positional word k of the command line (c.words[k]) and where it is
  const word = k => ({ w: c.words[k], i: at.words[k] });
  try {
    // the scene (and, for test, every file or folder it names)
    if (SCENE_ACTIONS.includes(c.cmd)) {
      const ks = c.cmd === 'test' ? c.words.map((_, k) => k).slice(1) : c.words.length > 1 ? [1] : [];
      for (const k of ks) { const { w, i } = word(k); const r = set(i, here(w)); if (!inside(root, r)) return outside(c.cmd === 'test' ? 'The scene or folder' : 'The scene', r, root); }
    }
    // options whose value is a path (the core's and plugin's, as the parser read them, at the word the value is)
    for (const k of PATH_OPTS) {
      const v = c.opts?.[k], i = at.opts[k];
      if (typeof v !== 'string' || i === undefined) continue;
      const inline = !!at.inline?.[k];
      // (an option's value that is itself an option is no path: refused, never taken as a file named --json)
      if (k !== 'project' && v.startsWith('-')) return refuse('usage', `--${k} needs a path, not '${v.slice(0, 40)}'.`, `Give --${k} a path inside ${root} (a file whose name starts with - as ./${v.slice(0, 40)}).`);
      // (render's --out names a file: its folders where they really are, its own name never followed, as render then
      // writes it, replacing a link there; any other value is followed all the way, the way whatever uses it would)
      const p = k === 'project' ? projectAt(v) : k === 'out' && c.cmd === 'render' ? hereFile(v) : here(v);
      // (--out names a file: strictly inside, never the root itself, which the file written beside it would leave)
      if (!(k === 'out' ? isStrictlyInside : inside)(root, p)) return outside(k === 'project' ? 'The project' : `--${k}`, p, root);
      set(i, inline ? `--${k}=${p}` : p);
    }
    // a plugin command's own options with a path, as the one reading of its command line paired them (argv.js
    // readCommandArgs: the reading the command itself gets), checked and put back at the word each value is
    if (c.cmd === 'plugin' && c.sub === 'run') {
      for (const { key, at: i, inline } of c.run.values) {
        if (!PLUGIN_PATH_OPTS.includes(key)) continue;
        const v = inline ? argv[i].slice(argv[i].indexOf('=') + 1) : argv[i];
        let p;
        if (key === 'out') {
          // a file the command writes, perhaps with node:fs itself, which would write through a link at its name (or
          // replace it: Daedala cannot know which): where it leads, followed, strictly inside the root; then its folders
          // where they really are and its name never a link, so the path the command gets is the file itself
          const target = here(v);
          if (!isStrictlyInside(root, target)) return outside('--out', target, root);
          p = hereFile(v);
          let link = false;
          try { link = lstatSync(p).isSymbolicLink(); } catch { /* not there yet */ }
          if (link) return refuse('bad_out', `--out ${v} is a symbolic link (${p}, which leads to ${target}): a plugin's command could write through it, so it is not passed on.`, 'Name a file that is not a link: delete the link, or give the file it leads to.');
        } else p = here(v);
        if (!(key === 'out' ? isStrictlyInside : inside)(root, p)) return outside(`--${key}`, p, root);
        set(i, inline ? `--${key}=${p}` : p);
      }
    }
    // positional paths
    if (c.cmd === 'project' && c.sub === 'show' && c.words[2]) { const { w, i } = word(2); const r = set(i, projectAt(w)); if (!inside(root, r)) return outside('The project', r, root); }
    // project show with no folder: the working folder's project (the root, when the server started outside it)
    if (c.cmd === 'project' && c.sub === 'show' && !c.words[2] && typeof c.opts?.project !== 'string') { const p = realish(findProjectRoot(cwd) ?? cwd); if (!inside(root, p)) return outside('The working folder\'s project', p, root); }
    if (c.cmd === 'project' && c.sub === 'discover') for (let k = 2; k < c.words.length; k++) { const { w, i } = word(k); const r = set(i, here(w)); if (!inside(root, r)) return outside('The folder to search', r, root); }
    if (c.cmd === 'params' && !['set', 'unset'].includes(c.sub)) for (let k = 1; k < c.words.length; k++) { const { w, i } = word(k); const r = set(i, here(w)); if (!inside(root, r)) return outside('The scene', r, root); }
    if (c.cmd === 'plugin' && c.sub === 'add' && c.words[2]) {
      const s = parseSource(c.words[2], { cwd });
      if (s.type === 'path' && !inside(root, realish(s.path))) return outside('The plugin', realish(s.path), root);
    }
    // the project a command works on when it names none: the one holding the working folder
    if (typeof c.opts?.project !== 'string') {
      if (PROJECT_ACTIONS.includes(c.cmd)) { const p = realish(findProjectRoot(cwd) ?? cwd); if (!inside(root, p)) return outside('The working folder\'s project', p, root); }
      if (c.cmd === 'plugin' || c.cmd === 'catalog') { const p = findRoot(cwd); if (p && !inside(root, realish(p))) return outside('The working folder\'s project', realish(p), root); }
    } else if (c.cmd === 'plugin' || c.cmd === 'catalog') {
      // the folder the plugin loader works from is the nearest with a lockfile, daedala.json or package.json at or above the
      // project named: that one must be inside the root too (a folder with none of them would lend it the one above)
      const p = findRoot(projectAt(c.opts.project));
      if (p && !inside(root, realish(p))) return outside('The plugins\' project', realish(p), root);
    }
  } catch (e) {
    // a project name that is not registered, a source that is not one, a path that names no file: the command's own error
    return { code: 1, result: { ok: false, error: typeof e?.toJSON === 'function' ? e.toJSON() : { code: e?.code ?? 'usage', message: String(e?.message ?? e) } } };
  }
  return null;
}

// One tool call. ctx: { root, cwd }.
export async function call(name, a = {}, who = { source: 'mcp' }, ctx = {}) {
  const root = ctx.root ?? mcpRoot(), cwd = ctx.cwd ?? process.cwd();
  if (a === null || typeof a !== 'object' || Array.isArray(a)) a = {};
  // words that are options are not search words (they would be read as the command's options)
  if (name === 'daedala_find') return capture(['find', ...(typeof a.words === 'string' ? a.words.split(/\s+/).filter(w => w && !w.startsWith('-')) : [])], { ...who, box: root });
  if (name === 'daedala_describe') { const op = typeof a.op === 'string' ? a.op : ''; if (op.startsWith('-')) return refuse('usage', `'${op.slice(0, 40)}' is not an op name.`); return capture(['describe', op], { ...who, box: root }); }
  if (name === 'daedala_run') {
    if (!ACTIONS.includes(a.action)) return refuse('not_allowed', `'${String(a.action ?? '').slice(0, 40)}' is not an action of daedala_run.`, `Actions: ${ACTIONS.join(', ')}. init, console, mcp, demo, build-page and view are the user's to run in their terminal.`);
    for (const k of ['scene', 'project', 'node', 'view', 'color', 'size']) if (a[k] !== undefined && typeof a[k] !== 'string') return refuse('usage', `${k} must be a string.`);
    const scene = SCENE_ACTIONS.includes(a.action);
    if (scene && !a.scene) return refuse('usage', `${a.action} needs a scene file.`, 'Pass scene: the path to a .ts/.js scene (or a folder, for test).');
    const given = [a.action, ...(scene ? [a.scene, ...(a.node ? [a.node] : [])] : []), ...(Array.isArray(a.args) ? a.args.map(String) : [])];
    if (a.action === 'render') { if (a.view) given.push('--view', a.view); if (a.color) given.push('--color', a.color); if (a.size) given.push('--size', a.size); if (a.checker) given.push('--checker', String(a.checker)); }
    if (a.force) given.push('--force');
    if (a.project) given.push('--project', a.project);
    if (a.set && typeof a.set === 'object') for (const [k, v] of Object.entries(a.set)) given.push('--set', `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`);
    // discovery with no folder named searches the root (never ~/Projects and ~/github, outside it)
    if (a.action === 'project') { try { const c = commandOf(given); if (c.sub === 'discover' && c.words.length === 2) given.push(root); } catch { /* check() reports it */ } }
    // the command line exactly as it will run (capture() answers in JSON: --json once, at the end), so what is checked is
    // what runs: a --json among the call's words, which capture would take out, can never pair an option with another value
    const argv = [...given.filter(x => x !== '--json'), '--json'];
    const checked = check(a, argv, root, cwd);
    if (checked.refused) return checked.refused;
    // the call runs boxed in the root, on the paths as checked: nothing outside it (links followed) is imported or run
    // (project/trust.js), and no path is read again from the call's text
    const r = await capture(checked.argv, { ...who, box: root });
    // the registered projects an agent sees are those inside the root
    if (a.action === 'project' && Array.isArray(r.result?.projects)) {
      r.result.projects = r.result.projects.filter(p => typeof p.dir === 'string' && insideReal(root, p.dir));
      for (const p of r.result.projects) if (Array.isArray(p.worktrees)) p.worktrees = p.worktrees.filter(w => insideReal(root, w.dir));
    }
    return r;
  }
  return refuse('unknown_tool', `There is no tool '${name}'.`);
}

export async function serve({ root: given } = {}) {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const root = mcpRoot(given);
  // a server started inside another's root (by a process an MCP call started) works inside it: never with a root above it
  const active = runBox();
  if (active && !isInside(active, root)) throw new DaedalaError('outside_root', `--root ${root} is outside the MCP server's root this process runs in (${active}), so no server starts there.`, { hint: 'Give a --root inside it.' });
  // the server's own process is held to the root from here on, even outside a call's context (context.js lockBox: a
  // callback that lost its call's context is still boxed); and every process a call starts carries it (context.js boxEnv
  // reads it back): a bake script, a page build and what they run in turn are held to it as the call itself is
  lockBox(root);
  process.env.DAEDALA_BOX = root;
  // a server started outside its root works from the root: what a call names by default (the working folder's project,
  // its plugins for find and describe) is the root's, never the folder outside it
  if (!insideReal(root, process.cwd())) process.chdir(root);
  const cwd = process.cwd();
  const send = m => process.stdout.write(JSON.stringify(m) + '\n');
  const rl = createInterface({ input: process.stdin });
  const who = { source: 'mcp' };
  for await (const line of rl) {
    if (!line.trim()) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    const { id, method, params } = msg;
    if (id === undefined) continue;   // notifications (initialized, cancelled) need no answer
    try {
      if (method === 'initialize') {
        const ci = params?.clientInfo;
        if (ci?.name) who.agent = `${ci.name}${ci.version ? `/${ci.version}` : ''}`.slice(0, 80);
      }
      if (method === 'initialize') send({ jsonrpc: '2.0', id, result: { protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'daedala', version: pkg.version }, instructions: `Daedala's tools. Every path stays inside ${root}; trusting plugins and projects is the user's to do, not a tool's.` } });
      else if (method === 'ping') send({ jsonrpc: '2.0', id, result: {} });
      else if (method === 'tools/list') send({ jsonrpc: '2.0', id, result: { tools: tools(root) } });
      else if (method === 'tools/call') {
        const { code, result } = await call(params?.name, params?.arguments, who, { root, cwd });
        const content = [{ type: 'text', text: JSON.stringify(result, null, 1) }];
        // the picture only from inside the root (the --out check keeps it there; this makes sure)
        if (params?.name === 'daedala_run' && params?.arguments?.action === 'render' && result.ok && typeof result.file === 'string' && existsSync(result.file) && insideReal(root, result.file)) {
          // the picture where it really is (checked inside the root just now), a plain file of at most 64 MB
          try { content.push({ type: 'image', data: readPlainFile(realish(result.file), { max: 64 * 1024 * 1024, what: 'The picture', encoding: null, real: true }).toString('base64'), mimeType: 'image/png' }); } catch { /* not a picture to send */ }
        }
        send({ jsonrpc: '2.0', id, result: { content, isError: code !== 0 } });
      } else send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
    } catch (e) { send({ jsonrpc: '2.0', id, error: { code: -32603, message: String(e?.message ?? e) } }); }
  }
}
