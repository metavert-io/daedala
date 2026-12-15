// daedala mcp: a Model Context Protocol server over stdio (newline-delimited JSON-RPC), so agents can drive Daedala as tools.
// Its tools, the same as the command line (and run through it, so the answers are identical):
//   daedala_find      list ops, or those matching some words
//   daedala_describe  one op: settings, inputs, example, pitfalls
//   daedala_catalog   everything Daedala can do (ops, solvers, nodes, page modules with their signatures, commands, plugins,
//                     presets), or one entry in full
//   daedala_inspect   one node's numbers (inspect), grouped by a prim attribute with `by`
//   daedala_render    one node, or several drawn together, to a PNG returned as an image: views, a camera of its own, a clip
//                     plane, a filmstrip, wireframe, normals, axes, a machine's audit close up
//   daedala_test      a scene's or a folder's checks
//   daedala_run       graph | cook | inspect | render | test on a scene file (render also returns the picture), and the
//                     project commands: project, bake, log, cache, history, outputs, params, profile, plugin and catalog;
//                     `args` carries the rest of the command line, `set` the params for the run
// The typed tools take their options as named, typed values, each checked (type, range, length) before anything runs,
// against the limits the command line holds to (ARGS below); they then run as daedala_run does, with the same checks of
// every path against the root.
// Runs are logged with source 'mcp' and the client's name and version (from initialize) as the agent.
//
// An agent is not the person: what it can reach is fenced in. The server has a root (--root <dir>, else the project
// holding the working folder, else the working folder) and every path a call names (a scene, a project, --out, --dir,
// --daedala, a folder to search, a plugin's path) must stay inside it, links followed. Only the actions above run, and
// of `project` and `plugin` only what reads, cooks or reviews: nothing through MCP trusts a plugin or a project (no
// plugin trust, no --trust or --yes), adds a project (it registers it), starts the console or another MCP server, or makes
// a project. Trusting stays a person's act, in their terminal or the console.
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
import { RENDER_LIMITS } from '../geo/limits.js';
import { RENDER_RANGES, RENDER_VIEWS } from '../render/render.js';
import { CATALOG_KINDS } from './catalog.js';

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

// ------------------------------------------------------------------ the typed tools' arguments
// Each argument a typed tool takes: its JSON type, and its length, range, pattern or values, from the limits the command
// line holds to (render.js RENDER_RANGES and RENDER_VIEWS, geo/limits.js RENDER_LIMITS, the catalog's kinds). Checked
// before anything runs (checkArgs): a value of the wrong type, too long, out of range or of a shape the command would not
// take is refused with 'usage' (the pixels a render would draw in all, past RENDER_LIMITS.pixels, with 'over_limit').
// Paths are checked against the root afterwards (check()); node names against the graph by the command (unknown_node).
const PATH = { type: 'string', minLength: 1, maxLength: 4096 };
const NODE = '[A-Za-z_][A-Za-z0-9_-]{0,255}';
const ATTRIB = '^[A-Za-z_][A-Za-z0-9_]{0,255}$';
const PARAM = /^[A-Za-z_][A-Za-z0-9_.-]{0,255}$/;
export const SET_LIMITS = Object.freeze({ params: 256, value: 1 << 16 });
const ARGS = {
  scene: { ...PATH, description: 'Path to the scene file' },
  project: { ...PATH, description: 'A project folder or registered name' },
  node: { type: 'string', minLength: 1, maxLength: 256, pattern: `^${NODE}$`, description: 'A node name' },
  nodes: { type: 'string', minLength: 1, maxLength: 257 * RENDER_LIMITS.nodes, pattern: `^${NODE}(,${NODE}){0,${RENDER_LIMITS.nodes - 1}}$`, description: `A node name, or up to ${RENDER_LIMITS.nodes} joined by commas ('a,b'), drawn together, each tinted` },
  by: { type: 'string', maxLength: 256, pattern: ATTRIB, description: "A prim attribute to group by, e.g. 'part' or 'mat'" },
  view: { type: 'string', enum: [...RENDER_VIEWS] },
  cam: { type: 'string', maxLength: 256, pattern: '^[-+0-9.eE ,]+$', description: `A camera of its own: 'x,y,z,tx,ty,tz' (eye, then the point it looks at; each within ±${RENDER_RANGES.coordinate}); instead of the view` },
  fov: { type: 'number', minimum: RENDER_RANGES.fov[0], maximum: RENDER_RANGES.fov[1], description: `The camera's vertical field of view in degrees (${RENDER_RANGES.fov[0]} to ${RENDER_RANGES.fov[1]}, 35)` },
  clip: { type: 'string', maxLength: 64, pattern: '^\\s*[xyzXYZ]\\s*(<=|>=|<|>)\\s*[-+0-9.eE]+\\s*$', description: "Cut everything at an axis plane and keep one side, to see inside: e.g. 'y<2.5' or 'x>=0'" },
  frame: { type: 'integer', minimum: -RENDER_RANGES.frame, maximum: RENDER_RANGES.frame, description: 'One recorded frame (negative: from the end)' },
  frames: { type: 'string', maxLength: 1024, pattern: '^-?[0-9]{1,9}(,-?[0-9]{1,9}){0,' + (RENDER_LIMITS.frames - 1) + '}$', description: `A filmstrip: up to ${RENDER_LIMITS.frames} frame numbers, e.g. '0,15,30,45'` },
  wireframe: { type: 'boolean', description: 'Draw the edges over the faces' },
  normals: { type: 'boolean', description: "Colour faces by their world normal (x red, y green, z blue): a face turned inside out shows the wrong colour" },
  axes: { type: 'boolean', description: "The world's axes (x red, y green, z blue) and a 1 m grid" },
  auditHit: { type: 'boolean', description: "A machine's deepest interpenetration (detail.machine.penetration), close up, at the frame of its time where a node drawn records frames" },
  color: { type: 'string', maxLength: 256, pattern: ATTRIB, description: 'False colour by this point attribute or volume layer (one scale for every node drawn)' },
  checker: { type: 'number', minimum: RENDER_RANGES.checker[0], maximum: RENDER_RANGES.checker[1], description: 'A checker texture through the uv attribute, this many squares across (judges an unwrap)' },
  size: { type: 'string', maxLength: 11, pattern: '^[0-9]{1,5}x[0-9]{1,5}$', description: `The picture's width x height in pixels (960x640; at most ${RENDER_LIMITS.width}x${RENDER_LIMITS.height}, and ${RENDER_LIMITS.pixels} pixels drawn in all: width x height x frames x nodes)` },
  out: { ...PATH, description: 'Where the PNG goes' },
  set: { type: 'object', maxProperties: SET_LIMITS.params, description: `Params for this run, as --set name=value: e.g. { wind: 8 } (scenes read them with g.param); at most ${SET_LIMITS.params}, each value at most ${SET_LIMITS.value} characters as JSON`, additionalProperties: true },
  force: { type: 'boolean', description: 'Cook again, ignoring the cache' },
  words: { type: 'string', maxLength: 1024, description: 'Words to search for, or one exact name for its entry in full' },
  kind: { type: 'string', enum: [...CATALOG_KINDS] },
  category: { type: 'string', maxLength: 256, pattern: '^[A-Za-z0-9 ,._-]*$', description: 'Only these categories (comma-separated)' },
};
const arg = (k, extra = {}) => ({ ...ARGS[k], ...extra });
const TYPED = root => ({
  daedala_catalog: { required: [], properties: { words: arg('words', { description: "Search words, or one exact name for its full entry: e.g. 'liquid-surface', 'kit', 'machine', 'water'" }), kind: arg('kind'), category: arg('category'), project: arg('project', { description: `A project folder or registered name inside ${root}, whose plugins are listed too` }) } },
  daedala_inspect: { required: ['scene', 'node'], properties: { scene: arg('scene', { description: `Path to the scene file inside ${root}` }), node: arg('node'), by: arg('by'), set: arg('set'), force: arg('force') } },
  daedala_render: { required: ['scene', 'node'], properties: { scene: arg('scene', { description: `Path to the scene file inside ${root}` }), node: arg('nodes'), view: arg('view'), cam: arg('cam'), fov: arg('fov'), clip: arg('clip'), frame: arg('frame'), frames: arg('frames'), wireframe: arg('wireframe'), normals: arg('normals'), axes: arg('axes'), auditHit: arg('auditHit'), color: arg('color'), checker: arg('checker'), size: arg('size'), out: arg('out', { description: `Where the PNG goes, a file inside ${root} (default: out/ beside the scene)` }), set: arg('set'), force: arg('force') } },
  daedala_test: { required: ['scene'], properties: { scene: arg('scene', { description: `Path to a scene file or a folder of them inside ${root}` }), set: arg('set'), force: arg('force') } },
});
// daedala_run's own fields, checked the same way (its other fields are left as they were: args holds the command line)
const RUN_FIELDS = { scene: ARGS.scene, project: ARGS.project, node: ARGS.nodes, view: ARGS.view, color: ARGS.color, size: ARGS.size, checker: ARGS.checker, cam: ARGS.cam, fov: ARGS.fov, clip: ARGS.clip, frame: ARGS.frame, frames: ARGS.frames, by: ARGS.by, out: ARGS.out, wireframe: ARGS.wireframe, normals: ARGS.normals, axes: ARGS.axes, auditHit: ARGS.auditHit, set: ARGS.set, force: ARGS.force };

// One value against its spec: null when it fits, else why not
function badValue(k, v, spec) {
  const what = `${k} must be`;
  if (spec.type === 'string') {
    if (typeof v !== 'string') return `${what} a string`;
    if (spec.minLength && v.length < spec.minLength) return `${what} at least ${spec.minLength} character${spec.minLength > 1 ? 's' : ''}`;
    if (spec.maxLength !== undefined && v.length > spec.maxLength) return `${what} at most ${spec.maxLength} characters (it has ${v.length})`;
    if (/[\0]/.test(v)) return `${what} free of NUL characters`;
    if (spec.enum && !spec.enum.includes(v)) return `${what} one of ${spec.enum.join(', ')}`;
    if (spec.pattern && !new RegExp(spec.pattern).test(v)) return `${what} ${spec.description ? spec.description.charAt(0).toLowerCase() + spec.description.slice(1) : `a match for ${spec.pattern}`} (got '${v.slice(0, 60)}')`;
    return null;
  }
  if (spec.type === 'number' || spec.type === 'integer') {
    if (typeof v !== 'number' || !Number.isFinite(v)) return `${what} a number`;
    if (spec.type === 'integer' && !Number.isInteger(v)) return `${what} a whole number`;
    if ((spec.minimum !== undefined && v < spec.minimum) || (spec.maximum !== undefined && v > spec.maximum)) return `${what} from ${spec.minimum} to ${spec.maximum} (got ${v})`;
    return null;
  }
  if (spec.type === 'boolean') return typeof v === 'boolean' ? null : `${what} true or false`;
  if (spec.type === 'object') {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return `${what} an object`;
    const keys = Object.keys(v);
    if (spec.maxProperties !== undefined && keys.length > spec.maxProperties) return `${what} at most ${spec.maxProperties} entries (it has ${keys.length})`;
    if (k === 'set') for (const [name, x] of Object.entries(v)) {
      if (!PARAM.test(name)) return `set's names must be param names (letters, digits, _, . and -; got '${name.slice(0, 60)}')`;
      let text;
      try { text = typeof x === 'string' ? x : JSON.stringify(x); } catch { text = undefined; }
      if (typeof text !== 'string') return `set.${name} must be a string, a number, true or false, a list or an object`;
      if (typeof x === 'number' && !Number.isFinite(x)) return `set.${name} must be a finite number`;
      if (text.length > SET_LIMITS.value) return `set.${name} must be at most ${SET_LIMITS.value} characters as JSON (it has ${text.length})`;
    }
    return null;
  }
  return null;
}
// A typed tool's arguments, or daedala_run's fields (strict: false leaves other fields alone): null when every one fits
// (and, for a render, the pixels it would draw fit RENDER_LIMITS), else the refusal to send back.
// (an argument's name is the client's: looked up as an own property only, so __proto__, constructor or toString is no
// argument a tool takes, and an inherited one never stands for one that is missing)
export function checkArgs(props, a, { required = [], strict = true } = {}) {
  for (const k of required) if (!Object.hasOwn(a, k) || a[k] === undefined) return refuse('usage', `${k} is needed.`);
  for (const [k, v] of Object.entries(a)) {
    const spec = Object.hasOwn(props, k) ? props[k] : null;
    if (!spec) { if (strict) return refuse('usage', `There is no argument '${String(k).slice(0, 40)}' here.`, `Arguments: ${Object.keys(props).join(', ')}.`); continue; }
    if (v === undefined) continue;
    const why = badValue(k, v, spec);
    if (why) return refuse('usage', `${why}.`, spec.description);
  }
  // what a render would draw in all (render.js and the CLI hold to the same, before anything is made)
  if (a.size !== undefined || a.frames !== undefined || (typeof a.node === 'string' && a.node.includes(','))) {
    const [w, h] = String(a.size ?? '960x640').split('x').map(Number), frames = a.frames ? String(a.frames).split(',').length : 1, nodes = typeof a.node === 'string' ? a.node.split(',').length : 1;
    if (w < 1 || h < 1) return refuse('usage', 'size must be at least 1x1 pixels.');
    if (w > RENDER_LIMITS.width || h > RENDER_LIMITS.height) return refuse('over_limit', `A picture of ${w}x${h} pixels is larger than the ${RENDER_LIMITS.width}x${RENDER_LIMITS.height} a render may be (RENDER_LIMITS).`, 'Ask for a smaller size.');
    if (w * h * frames * nodes > RENDER_LIMITS.pixels) return refuse('over_limit', `A render of ${w}x${h} pixels x ${frames} frames x ${nodes} nodes would draw ${w * h * frames * nodes} pixels, more than the ${RENDER_LIMITS.pixels} a render may (RENDER_LIMITS.pixels).`, 'A smaller size, fewer frames or fewer nodes.');
  }
  if (a.auditHit === true && (a.cam !== undefined || a.frames !== undefined)) return refuse('usage', 'auditHit places the camera and picks the frame itself: leave out cam and frames.');
  return null;
}

const tools = root => [
  { name: 'daedala_find', description: 'List Daedala ops (procedural geometry, fields, simulation, code), or those matching some words.', inputSchema: { type: 'object', properties: { words: { type: 'string', description: "e.g. 'water' or 'curve resample'" } } } },
  { name: 'daedala_describe', description: "One op's settings (types, defaults, ranges), inputs, an example call and its pitfalls. Read this before using an op.", inputSchema: { type: 'object', properties: { op: { type: 'string' } }, required: ['op'] } },
  ...[
    ['daedala_catalog', 'Everything Daedala can do: ops, page solvers and nodes, page modules (with their functions\' signatures), commands, plugins and presets, each with how to use it. Give words to search, or one exact name for its full entry.'],
    ['daedala_inspect', `One cooked node's numbers: counts, bounds, attribute ranges, mesh defects, fields and frames; with by (a prim attribute: 'part', 'mat'), each group's prims and bounding box. The scene must be inside ${root}.`],
    ['daedala_render', `Draw a node to a PNG, returned as an image: one node, or several joined by commas drawn together (each tinted). A view or a camera of its own (cam, fov); clip cuts at a plane to see inside; frames makes a filmstrip; wireframe, normals and axes check a mesh; auditHit looks closely at a machine's deepest interpenetration. Paths stay inside ${root}.`],
    ['daedala_test', `Run every check (g.assert) in a scene file, or in each scene of a folder, inside ${root}.`],
  ].map(([name, description]) => { const t = TYPED(root)[name]; return { name, description, inputSchema: { type: 'object', additionalProperties: false, ...(t.required.length ? { required: t.required } : {}), properties: t.properties } }; }),
  {
    name: 'daedala_run',
    description: `Run a scene file (.ts/.js whose default export is graph(...)): 'graph' shows its nodes; 'cook' computes it; 'inspect' gives one node's counts, bounds, attribute ranges, mesh defects, fields and frames; 'render' draws one node to a PNG (returned as an image); 'test' runs its asserts (a file or a folder). Project actions (the same as the CLI's commands; args holds the rest of the command line): 'project' (args: list | show [dir] | discover [roots] [--add]: discovery registers projects without trusting them), 'bake' (args: [name]: run a bake from daedala.json), 'log' (args: --since 1h, --limit n, --run id, --type cook|node|assert|bake|output), 'cache' (sizes; args: --prune --older-than 7d | --unused | --all, --dry-run), 'history' (graph snapshots; args: [graph] [--at hash] | --key <cache key>: which graph version made it), 'outputs' (the files written and the nodes that made them; args: [file] [--verify]), 'params' (the scenes' params and values; args: [scene] | set name=value | unset name), 'profile' (time and memory by node and op from the log; args: --since, --run, --by ms|peak). \`set\` gives params for this run. 'plugin' runs \`daedala plugin\` with args: ['list'], ['show', name], ['test'], ['run', command, ...] (adding or installing a plugin is the user's to do). 'catalog' lists everything Daedala can do (ops, solvers, nodes, page modules, commands, plugins, presets) with how to use each; args: words to search, or a name for one entry in full, and ['--kind', 'op'|'solver'|'node'|'module'|'command'|'plugin'|'preset']. Every path (scene, project, --out, --dir, a folder to search, a plugin's path) must be inside ${root}. Trusting a plugin or a project (plugin trust, --trust, --yes, project trust) is the user's to do in their terminal or the console, never through this tool; so are project add, init, console and demo. Errors come back as { code, message, node, op, hint }.`,
    inputSchema: {
      type: 'object', required: ['action'],
      properties: {
        action: { type: 'string', enum: ACTIONS },
        set: { type: 'object', description: "Params for this run, as --set name=value: e.g. { wind: 8 } (scenes read them with g.param).", additionalProperties: true },
        scene: { type: 'string', description: `Path to the scene file (or, for test, a folder), inside ${root}. Needed by graph, cook, inspect, render and test.` },
        project: { type: 'string', description: `For project actions: the project folder or registered name, inside ${root} (default: the project holding the working folder).` },
        args: { type: 'array', items: { type: 'string' }, description: "The rest of the command line, as the CLI takes it, e.g. ['discover'] for project or ['--since', '2h'] for log. --project is not taken here: use the project field." },
        node: arg('nodes', { description: 'The node, for inspect and render (cook: optional, cooks just that node; render: several joined by commas are drawn together).' }),
        view: arg('view'),
        color: arg('color', { description: 'Colour a render by this attribute or layer.' }),
        size: arg('size'),
        checker: arg('checker', { description: 'Render with a checker texture through the uv attribute, this many squares across (judges an unwrap).' }),
        cam: arg('cam'), fov: arg('fov'), clip: arg('clip'), frame: arg('frame'), frames: arg('frames'), wireframe: arg('wireframe'), normals: arg('normals'), axes: arg('axes'), auditHit: arg('auditHit'),
        by: arg('by', { description: "For inspect: group by a prim attribute ('part', 'mat')." }),
        out: arg('out', { description: `For render: where the PNG goes, a file inside ${root}.` }),
        force: arg('force'),
      },
    },
  },
];

// the tools as tools/list sends them, for a root
export const toolsFor = root => tools(root);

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
  // the typed tools: every argument checked first (type, range, length: ARGS), then run as daedala_run runs them
  // (a tool's name is the client's: an own property of the typed tools only, so constructor or toString is no tool)
  const typedTools = TYPED(root), typed = typeof name === 'string' && Object.hasOwn(typedTools, name) ? typedTools[name] : null;
  if (typed) {
    const no = checkArgs(typed.properties, a, { required: typed.required });
    if (no) return no;
    if (name === 'daedala_catalog') {
      const args = [...(a.words ? a.words.split(/\s+/).filter(w => w && !w.startsWith('-')) : []), ...(a.kind ? ['--kind', a.kind] : []), ...(a.category ? ['--category', a.category] : [])];
      return call('daedala_run', { action: 'catalog', args, ...(a.project !== undefined ? { project: a.project } : {}) }, who, ctx);
    }
    return call('daedala_run', { ...a, action: name.slice('daedala_'.length) }, who, ctx);
  }
  if (name === 'daedala_run') {
    if (!ACTIONS.includes(a.action)) return refuse('not_allowed', `'${String(a.action ?? '').slice(0, 40)}' is not an action of daedala_run.`, `Actions: ${ACTIONS.join(', ')}. init, console, mcp, demo, build-page and view are the user's to run in their terminal.`);
    // (its fields checked as the typed tools' are: type, range, length; args is the command line, read by the command)
    const no = checkArgs(RUN_FIELDS, a, { strict: false });
    if (no) return no;
    if (a.args !== undefined && !(Array.isArray(a.args) && a.args.length <= 256 && a.args.every(x => ['string', 'number', 'boolean'].includes(typeof x) && String(x).length <= 4096))) return refuse('usage', 'args must be a list of at most 256 words, each at most 4096 characters.');
    const scene = SCENE_ACTIONS.includes(a.action);
    if (scene && !a.scene) return refuse('usage', `${a.action} needs a scene file.`, 'Pass scene: the path to a .ts/.js scene (or a folder, for test).');
    const given = [a.action, ...(scene ? [a.scene, ...(a.node ? [a.node] : [])] : []), ...(Array.isArray(a.args) ? a.args.map(String) : [])];
    if (a.action === 'inspect' && a.by !== undefined) given.push('--by', a.by);
    if (a.action === 'render') {
      for (const k of ['view', 'color', 'size', 'cam', 'clip', 'frames', 'out']) if (a[k] !== undefined) given.push(`--${k}`, String(a[k]));
      for (const k of ['checker', 'fov', 'frame']) if (a[k] !== undefined) given.push(`--${k}`, String(a[k]));
      for (const [k, flag] of [['wireframe', 'wireframe'], ['normals', 'normals'], ['axes', 'axes'], ['auditHit', 'audit-hit']]) if (a[k] === true) given.push(`--${flag}`);
    }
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
        const drew = params?.name === 'daedala_render' || (params?.name === 'daedala_run' && params?.arguments?.action === 'render');
        if (drew && result.ok && typeof result.file === 'string' && existsSync(result.file) && insideReal(root, result.file)) {
          // the picture where it really is (checked inside the root just now), a plain file of at most 64 MB
          try { content.push({ type: 'image', data: readPlainFile(realish(result.file), { max: 64 * 1024 * 1024, what: 'The picture', encoding: null, real: true }).toString('base64'), mimeType: 'image/png' }); } catch { /* not a picture to send */ }
        }
        send({ jsonrpc: '2.0', id, result: { content, isError: code !== 0 } });
      } else send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
    } catch (e) { send({ jsonrpc: '2.0', id, error: { code: -32603, message: String(e?.message ?? e) } }); }
  }
}
